import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { executableOnPath } from "../claude-bin";

export function antigravityBinary(env: NodeJS.ProcessEnv = process.env, home = homedir()): string | undefined {
  const override = env.GRANTTAP_ANTIGRAVITY_BIN;
  // Its installer's folder: `~/.local/bin`, on Windows `%LOCALAPPDATA%\agy\bin`.
  const local = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
  const candidates = override ? [override]
    : [executableOnPath("agy", env, [join(home, ".local", "bin"), ...(process.platform === "win32" ? [join(local, "agy", "bin")] : [])])];
  for (const path of candidates) {
    if (!path) continue;
    try {
      if (!statSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch { /* Try the standard installer path next. */ }
  }
  return undefined;
}
