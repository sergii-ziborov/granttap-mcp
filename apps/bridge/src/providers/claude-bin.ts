/**
 * Which Claude Code answers the phone.
 *
 * A chat the user opened in the Claude desktop app was written by the Claude
 * Code the app ships, and an older `claude` on PATH cannot resume it: the API
 * refuses with "Claude Code X does not support model version Y". The app keeps
 * its own copies of Claude Code on this Mac, and the native installer keeps
 * every version it ever installed, so the newest one present is the one to
 * use. Nothing is downloaded or updated here — the helper never changes the
 * user's tools — only chosen. An explicit `GRANTTAP_CLAUDE_BIN` still wins.
 */
import { accessSync, constants, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { binaryVersion } from "../tools/version";
import { findExecutable, npmGlobalBin } from "../tools/launch";

export type ClaudeBinary = { path: string; version?: string };

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** `2.1.260` from an installer's directory name such as `2.1.260`. */
export function versionOf(segment: string): string | undefined {
  return /^v?(\d+\.\d+\.\d+)$/.exec(segment.trim())?.[1];
}

export function compareVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

/** `command` on PATH, then in `extra`; on Windows as its `.exe`/`.cmd`, never npm's Git Bash script (`../tools/launch`). */
export function executableOnPath(command: string, env: NodeJS.ProcessEnv = process.env, extra: string[] = []): string | undefined {
  return findExecutable(command, env, extra, process.platform, executable);
}

function versioned(path: string): ClaudeBinary {
  // The native installer and the app state the version in the path; any other
  // install is asked once and remembered until the binary changes.
  const version = binaryVersion(path);
  return version ? { path, version } : { path };
}

function children(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Every Claude Code this Mac keeps, newest first; PATH's own `claude` included. */
export function installedClaudeBinaries(
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): ClaudeBinary[] {
  const found: ClaudeBinary[] = [];
  // The native installer's launcher; on Windows a copy, not a link into `versions`.
  const fromPath = executableOnPath("claude", env, [join(home, ".local", "bin"), ...npmGlobalBin(env, home)]);
  if (fromPath) found.push(versioned(fromPath));
  const installer = join(home, ".local", "share", "claude", "versions");
  for (const name of children(installer)) {
    const path = join(installer, name);
    if (versionOf(name) && executable(path)) found.push({ path, version: versionOf(name) });
  }
  const app = join(home, "Library", "Application Support", "Claude", "claude-code");
  for (const name of children(app)) {
    const path = join(app, name, "claude.app", "Contents", "MacOS", "claude");
    if (versionOf(name) && executable(path)) found.push({ path, version: versionOf(name) });
  }
  return found.sort((left, right) => {
    if (left.version && right.version) return compareVersions(right.version, left.version);
    return left.version ? -1 : right.version ? 1 : 0;
  });
}

/** The explicit override, else the newest installed; none when this Mac has no Claude Code. */
export function installedClaudeBinary(
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): ClaudeBinary | undefined {
  const override = env.GRANTTAP_CLAUDE_BIN ?? env.NODVOX_CLAUDE_BIN;
  if (override) return versioned(override);
  return installedClaudeBinaries(home, env)[0];
}

/**
 * The Claude Code to run: the explicit override, else the newest installed,
 * else plain `claude` for PATH to resolve.
 */
export function resolveClaudeBinary(
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): ClaudeBinary {
  return installedClaudeBinary(home, env) ?? { path: "claude" };
}

/**
 * The failure a too-old Claude Code reports, with the way out attached: the
 * version that answered, and the one command that replaces it.
 */
export function explainClaudeFailure(error: string, binary: ClaudeBinary): string {
  if (!/does not support|not supported|outdated|update claude code|upgrade/i.test(error)) return error;
  const which = binary.version ? `Claude Code ${binary.version}` : "This Claude Code";
  return `${error.trim()} — ${which} at ${binary.path} is older than this chat needs. `
    + "Run `claude update` on this Mac, or open the chat in the Claude app once so its newer Claude Code is present.";
}
