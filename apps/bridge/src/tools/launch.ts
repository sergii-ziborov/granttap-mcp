/**
 * Starting a coding agent's command-line tool the same way on every platform.
 *
 * On Windows, npm installs a tool as `claude.cmd` beside an extensionless
 * `claude`, a shell script for Git Bash. Node starts neither: it refuses a
 * `.cmd` without a shell (since 18.20.2, CVE-2024-27980) and cannot run the
 * script at all, so on 2026-12-08 a Windows PC could not sign in, check
 * sign-in or update Claude Code and Codex from the phone. A shell would read a
 * chat's prompt as commands, so none is used for it: npm's shim names the
 * script it runs, which runs under this Node instead. Any other `.cmd` or
 * `.bat` goes through cmd.exe only with arguments cmd.exe gives no meaning to.
 */
import { execFile, spawn, spawnSync, type ChildProcess, type ExecFileOptions, type SpawnOptions, type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { delimiter, posix, win32 } from "node:path";

export type Launch = { command: string; args: string[]; options: { windowsHide?: boolean; windowsVerbatimArguments?: boolean } };

/** What Windows runs for a bare command name, in the order cmd.exe tries them. */
const WINDOWS_EXTENSIONS = [".exe", ".cmd", ".bat", ".com"];
const SCRIPT = /\.(?:c|m)?js$/i;
/** Text cmd.exe passes through untouched: no quotes, `%`, `!`, `^`, `&`, `|`, `<`, `>`, `(`, `)` or line breaks. */
const CMD_PLAIN = /^[A-Za-z0-9_\-.,:/\\=@+~#[\]{} ]+$/;

function file(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

/** The names a command has on disk: itself, or on Windows each runnable extension of a bare name. */
export function executableNames(command: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== "win32" || win32.extname(command)) return [command];
  return WINDOWS_EXTENSIONS.map(extension => command + extension);
}

/** A command named with a directory, in either separator. */
export function hasDirectory(command: string): boolean {
  return command.includes("/") || command.includes("\\");
}

/**
 * Where Windows keeps the App Execution Aliases of Store and MSIX apps. The Claude desktop app puts a
 * `claude.exe` there, ahead of Claude Code on PATH: a PC with the app and no Claude Code read as having
 * Claude Code whose sign-in "could not be verified" (2026-12-09), and a chat would have opened the app.
 * No coding agent's own installer puts its tool there.
 */
const APP_ALIASES = /[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i;

/** The first `dir/name` that exists, searching PATH plus `extra` directories; never a Windows app's alias. */
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env, extra: string[] = [],
  platform: NodeJS.Platform = process.platform, runnable: (path: string) => boolean = file): string | undefined {
  const pathValue = platform === "win32" ? env.PATH ?? env.Path ?? "" : env.PATH ?? "";
  const directories = [...pathValue.split(platform === "win32" ? ";" : delimiter), ...extra]
    .filter(directory => directory && !(platform === "win32" && APP_ALIASES.test(directory.trim())));
  const join = platform === "win32" ? win32.join : posix.join;
  for (const directory of directories) {
    for (const candidate of executableNames(name, platform)) {
      const path = join(directory, candidate);
      if (runnable(path)) return path;
    }
  }
  return undefined;
}

/**
 * The script an npm `.cmd` shim runs, from the line ending in `%*` that names it relative to the shim:
 * `"%_prog%"  "%dp0%\node_modules\@anthropic-ai\claude-code\cli.js" %*`.
 */
export function npmShimTarget(shim: string, read: (path: string) => string = path => readFileSync(path, "utf8")): string | undefined {
  let text: string;
  try { text = read(shim); } catch { return undefined; }
  if (text.length > 16_384) return undefined;
  const named = [...text.matchAll(/"%~?dp0%?\\([^"%\r\n]+)"\s+%\*/g)].pop()?.[1];
  if (!named) return undefined;
  return win32.resolve(win32.dirname(shim), named);
}

/** Reject folders and npm shims whose own entry point disappeared after uninstall. */
export function runnableExecutable(path: string, platform = process.platform): boolean {
  if (!file(path) || (platform === "win32" && APP_ALIASES.test(win32.dirname(path)))) return false;
  try { accessSync(path, constants.X_OK); } catch { return false; }
  const script = platform === "win32" && /\.(?:cmd|bat)$/i.test(path) ? npmShimTarget(path) : undefined;
  return !script || file(script);
}

function viaCmd(command: string, args: string[], env: NodeJS.ProcessEnv): Launch {
  for (const part of [command, ...args]) {
    if (!CMD_PLAIN.test(part)) {
      throw Error(`${command} is a Windows batch file; cmd.exe cannot be given this text safely. Install the tool's native Windows build.`);
    }
  }
  const line = [command, ...args].map(part => part.includes(" ") || part === "" ? `"${part}"` : part).join(" ");
  return { command: env.ComSpec ?? env.COMSPEC ?? "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`],
    options: { windowsHide: true, windowsVerbatimArguments: true } };
}

/**
 * How to start `command args` here. Everywhere but Windows, unchanged. On Windows: an extensionless npm
 * script is replaced by its runnable twin, an npm shim by `node <script>`, other batch files by cmd.exe.
 */
export function launchCommand(command: string, args: string[], options: { platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv; exists?: (path: string) => boolean; read?: (path: string) => string; node?: string } = {}): Launch {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return { command, args, options: {} };
  const exists = options.exists ?? existsSync;
  const env = options.env ?? process.env;
  let target = command;
  if (!win32.extname(target) && hasDirectory(target)) {
    target = WINDOWS_EXTENSIONS.map(extension => target + extension).find(exists) ?? target;
  }
  const extension = win32.extname(target).toLowerCase();
  if (extension !== ".cmd" && extension !== ".bat") return { command: target, args, options: { windowsHide: true } };
  const script = npmShimTarget(target, options.read);
  if (script && exists(script)) {
    if (SCRIPT.test(script)) return { command: options.node ?? process.execPath, args: [script, ...args], options: { windowsHide: true } };
    if (/\.exe$/i.test(script)) return { command: script, args, options: { windowsHide: true } };
  }
  return viaCmd(target, args, env);
}

/** Where a launched tool really lives: the script behind an npm shim on Windows, else the command itself. */
export function launchedTarget(command: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return command;
  try {
    const launch = launchCommand(command, [], { platform });
    return launch.args[0] && launch.command === process.execPath ? launch.args[0] : launch.command;
  } catch { return command; }
}

/**
 * Where `npm install -g` puts its shims on Windows (`%APPDATA%\npm`), for a monitor whose PATH, set when it
 * started, lacks it. Elsewhere npm's bin is next to Node, which every provider run already has on PATH.
 */
export function npmGlobalBin(env: NodeJS.ProcessEnv = process.env, home = "", platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== "win32") return [];
  const roaming = env.APPDATA ?? (home ? win32.join(home, "AppData", "Roaming") : "");
  return [env.npm_config_prefix ?? env.NPM_CONFIG_PREFIX ?? (roaming ? win32.join(roaming, "npm") : "")].filter(Boolean);
}

/** A path with forward slashes, so layout patterns read Windows paths too. */
export function slashed(path: string): string {
  return path.replace(/\\/g, "/");
}

/** The tool a child was started for, which on Windows may differ from the Node that runs its script. */
export function toolOf(child: ChildProcess): string {
  return (child as ChildProcess & { granttapTool?: string }).granttapTool ?? child.spawnfile;
}

/**
 * `spawn` for a coding agent's tool, started the way this platform can (`launchCommand`). `T` names the
 * streams `options.stdio` opens, as `spawn`'s own overloads would.
 */
export function spawnTool<T extends ChildProcess = ChildProcess>(command: string, args: string[], options: SpawnOptions = {}): T {
  const launch = launchCommand(command, args);
  const child = spawn(launch.command, launch.args, { ...options, ...launch.options });
  (child as ChildProcess & { granttapTool?: string }).granttapTool = command;
  return child as T;
}

/** `spawnSync` for a coding agent's tool; a tool this platform cannot start reads as a failed run. */
export function spawnToolSync(command: string, args: string[], options: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string> {
  let launch: Launch;
  try { launch = launchCommand(command, args); } catch (error) {
    return { pid: 0, output: [], stdout: "", stderr: "", status: null, signal: null, error: error as Error };
  }
  return spawnSync(launch.command, launch.args, { ...options, ...launch.options });
}

/** `execFile` for a coding agent's tool, as text; a tool this platform cannot start reports its error. */
export function execFileTool(command: string, args: string[], options: ExecFileOptions,
  done: (error: Error | null, stdout: string, stderr: string) => void): void {
  let launch: Launch;
  try { launch = launchCommand(command, args); } catch (error) { done(error as Error, "", ""); return; }
  execFile(launch.command, launch.args, { ...options, ...launch.options, encoding: "utf8" },
    (error, stdout, stderr) => done(error, String(stdout), String(stderr)));
}
