/**
 * Installing a missing coding agent from the phone.
 *
 * The phone names only the agent. The command is fixed here: the vendor's own
 * installer from the vendor's own HTTPS address, exactly as its documentation
 * gives it (each checked to answer on 2026-12-08), downloaded in full before it
 * runs. None of them asks a question; Codex's is told not to. Each puts its
 * tool where `inspectTool` already looks, so the next status shows it without
 * a new PATH: `~/.local/bin`, `~/.grok/bin`, or on Windows
 * `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`, `%LOCALAPPDATA%\cursor-agent`,
 * `%LOCALAPPDATA%\agy\bin`, `%USERPROFILE%\.local\bin` and `%USERPROFILE%\.kimi-code\bin`.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, win32 } from "node:path";
import type { CodingAgent } from "../../../../packages/protocol/schema";
import { inspectTool, runUpdater, TOOL_NAMES, type ToolUpdateOutcome, type UpdateRunner } from "./updater";
import { askVersion, binaryVersion, forgetVersion, stripAnsi } from "./version";

const INSTALL_TIMEOUT_MS = 10 * 60_000;
const MAX_OUTPUT = 4_000;

/** The documented one-line installers: a shell script on macOS and Linux, a PowerShell one on Windows. */
export const INSTALLERS: Record<CodingAgent, { script: string; shell: "bash" | "sh"; powershell: string }> = {
  claude: { script: "https://claude.ai/install.sh", shell: "bash", powershell: "https://claude.ai/install.ps1" },
  codex: { script: "https://chatgpt.com/codex/install.sh", shell: "sh", powershell: "https://chatgpt.com/codex/install.ps1" },
  cursor: { script: "https://cursor.com/install", shell: "bash", powershell: "https://cursor.com/install?win32=true" },
  grok: { script: "https://x.ai/cli/install.sh", shell: "bash", powershell: "https://x.ai/cli/install.ps1" },
  antigravity: { script: "https://antigravity.google/cli/install.sh", shell: "bash",
    powershell: "https://antigravity.google/cli/install.ps1" },
  // Kimi Code CLI (MoonshotAI/kimi-code), into `~/.kimi-code/bin`; checked 2026-12-21.
  kimi: { script: "https://code.kimi.com/kimi-code/install.sh", shell: "bash",
    powershell: "https://code.kimi.com/kimi-code/install.ps1" },
};

export type InstallerHost = { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; exists: (path: string) => boolean;
  /** This runtime's Node, which fetches an installer where the computer has no curl. */
  node?: string };
const here = (): InstallerHost => ({ platform: process.platform, env: process.env, exists: existsSync, node: process.execPath });

/**
 * The installer fetched whole by Node, then run by its shell: a computer without curl still installs. 2026-12-09:
 * the owner wants the MCP to install a missing agent whenever the phone asks, never "install it yourself".
 */
const NODE_FETCH = "const [url, shell] = process.argv.slice(1);"
  + "fetch(url, { redirect: 'follow' }).then(r => { if (!r.ok) throw Error(url + ' answered HTTP ' + r.status); return r.text(); })"
  + ".then(text => { const run = require('node:child_process').spawnSync(shell, [], { input: text, stdio: ['pipe', 'inherit', 'inherit'] });"
  + " process.exit(run.status ?? 1); }).catch(error => { console.error(String(error)); process.exit(1); });";

function windowsPowerShell(env: NodeJS.ProcessEnv): string {
  return win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/** The installer as argv, or nothing when this computer lacks what it needs (PowerShell; bash or sh, and curl or Node). */
export function installerArgv(agent: CodingAgent, host: InstallerHost = here()): string[] | undefined {
  const installer = INSTALLERS[agent];
  if (host.platform === "win32") {
    const powershell = windowsPowerShell(host.env);
    return host.exists(powershell) ? [powershell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-Command", `irm '${installer.powershell}' | iex`] : undefined;
  }
  const shell = `/bin/${installer.shell}`;
  if (host.platform !== "darwin" && host.platform !== "linux") return undefined;
  if (!host.exists(shell)) return undefined;
  // Fetched whole first: a connection cut halfway must not run half an installer.
  if (!["/usr/bin/curl", "/bin/curl"].some(host.exists)) {
    return host.node && host.exists(host.node) ? [host.node, "-e", NODE_FETCH, installer.script, shell] : undefined;
  }
  return ["/bin/sh", "-c", `set -e; s="$(curl -fsSL '${installer.script}')"; printf '%s\\n' "$s" | ${shell}`];
}

/** The phone offers Install only for a tool that is missing and has an installer this computer can run. */
export function installSupported(agent: CodingAgent, installed: boolean, host: InstallerHost = here()): boolean {
  return !installed && installerArgv(agent, host) != null;
}

/** Run one missing tool's official installer and say what is there now. */
export async function installTool(
  agent: CodingAgent,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
  runner: UpdateRunner = runUpdater,
  host: InstallerHost = here(),
): Promise<ToolUpdateOutcome> {
  const name = TOOL_NAMES[agent];
  if (inspectTool(agent, env, home).path) return { ok: true, message: `${name} is already installed on this computer.` };
  const argv = installerArgv(agent, host);
  if (!argv) return { ok: false, message: `GrantTap cannot run ${name}'s installer on this computer. Install it from a terminal.` };
  const path = [dirname(process.execPath), env.PATH ?? env.Path ?? "", ...(host.platform === "win32" ? [] : ["/usr/bin", "/bin"])];
  const installerEnv = { ...env, PATH: path.filter(Boolean).join(host.platform === "win32" ? ";" : delimiter),
    ...(agent === "codex" ? { CODEX_NON_INTERACTIVE: "1" } : {}) };
  const result = await runner(argv, installerEnv, home, INSTALL_TIMEOUT_MS);
  forgetVersion();
  const installed = inspectTool(agent, env, home);
  const version = installed.version ?? (installed.path ? binaryVersion(installed.path, askVersion) : undefined);
  const output = stripAnsi(result.output).trim().slice(-MAX_OUTPUT) || undefined;
  const command = `${name} installer`;
  if (result.error || result.code !== 0) {
    const why = result.error ?? `exited with code ${result.code}`;
    return { ok: false, after: version, command, output, message: `${name} install failed: ${why}.` };
  }
  if (!installed.path) {
    return { ok: false, command, output,
      message: `${name}'s installer finished, but GrantTap cannot find ${name} where it installs. Restart MCP on this computer.` };
  }
  return { ok: true, after: version, command, output, message: version ? `${name} ${version} is installed.` : `${name} is installed.` };
}
