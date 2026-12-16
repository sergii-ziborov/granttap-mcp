/** Locate Codex for maintenance and choose a compatible CLI for background execution. */
import { homedir } from "node:os";
import { join } from "node:path";
import { compareVersions, executableOnPath, versionOf } from "./claude-bin";
import { npmGlobalBin, runnableExecutable } from "../tools/launch";
import { askVersion, binaryVersion } from "../tools/version";

/** Codex's own commands use the same profile for hooks, sign-in, status and turns. */
export function codexEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const profile = env.GRANTTAP_CODEX_DIR ?? env.NODVOX_CODEX_DIR;
  return profile != null ? { ...env, CODEX_HOME: profile } : env;
}

function defaultApplicationsRoot(home: string): string {
  return home === homedir() ? "/Applications" : join(home, "Applications");
}

function* desktopBinaries(home: string, applicationsRoot: string): Generator<string, void> {
  for (const app of ["ChatGPT.app", "Codex.app"]) {
    for (const root of new Set([applicationsRoot, join(home, "Applications")])) {
      for (const relative of [
        ["Contents", "Resources", "codex"],
        ["Contents", "Resources", "codex-cli", "CodexCLI.app", "Contents", "MacOS", "codex"],
      ]) {
        const candidate = join(root, app, ...relative);
        if (runnableExecutable(candidate)) yield candidate;
      }
    }
  }
}

/** Maintenance prefers an independently installed CLI when there is one. */
export function resolveCodexBinary(
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
  applicationsRoot = defaultApplicationsRoot(home),
): string {
  const override = env.GRANTTAP_CODEX_BIN ?? env.NODVOX_CODEX_BIN;
  if (override) return override;
  // Its installer's folder (`~/.local/bin`; on Windows `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`), then npm's.
  const local = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
  const found = executableOnPath("codex", env, [join(home, ".local", "bin"),
    ...(process.platform === "win32" ? [join(local, "Programs", "OpenAI", "Codex", "bin"), ...npmGlobalBin(env, home)] : [])]);
  return found ?? desktopBinaries(home, applicationsRoot).next().value ?? "codex";
}

/** Model reads and turns must use the same CLI when the desktop ships a newer stable version. */
export function resolveCodexExecutionBinary(
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
  applicationsRoot = defaultApplicationsRoot(home),
): string {
  let preferred = resolveCodexBinary(home, env, applicationsRoot);
  if ((env.GRANTTAP_CODEX_BIN ?? env.NODVOX_CODEX_BIN) || process.platform === "win32") return preferred;
  let version: string | undefined;
  for (const candidate of desktopBinaries(home, applicationsRoot)) {
    if (candidate === preferred) continue;
    version ??= versionOf(binaryVersion(preferred, askVersion) ?? "");
    const other = versionOf(binaryVersion(candidate, askVersion) ?? "");
    if (version && other && compareVersions(other, version) > 0) {
      preferred = candidate;
      version = other;
    }
  }
  return preferred;
}
