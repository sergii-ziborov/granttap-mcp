/** Resolve the Codex CLI that can resume desktop tasks from a background helper. */
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { executableOnPath } from "./claude-bin";
import { npmGlobalBin } from "../tools/launch";

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** launchd does not inherit the desktop app's CLI directory on PATH. */
export function resolveCodexBinary(
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
  applicationsRoot = home === homedir() ? "/Applications" : join(home, "Applications"),
): string {
  const override = env.GRANTTAP_CODEX_BIN ?? env.NODVOX_CODEX_BIN;
  if (override) return override;
  // Its installer's folder (`~/.local/bin`; on Windows `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`), then npm's.
  const local = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
  const found = executableOnPath("codex", env, [join(home, ".local", "bin"),
    ...(process.platform === "win32" ? [join(local, "Programs", "OpenAI", "Codex", "bin"), ...npmGlobalBin(env, home)] : [])]);
  if (found) return found;
  for (const app of ["ChatGPT.app", "Codex.app"]) {
    for (const root of [applicationsRoot, join(home, "Applications")]) {
      for (const relative of [
        ["Contents", "Resources", "codex"],
        ["Contents", "Resources", "codex-cli", "CodexCLI.app", "Contents", "MacOS", "codex"],
      ]) {
        const candidate = join(root, app, ...relative);
        if (executable(candidate)) return candidate;
      }
    }
  }
  return "codex";
}
