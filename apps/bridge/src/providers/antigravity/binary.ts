import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { executableOnPath } from "../claude-bin";

export function antigravityBinary(env: NodeJS.ProcessEnv = process.env, home = homedir()): string | undefined {
  const override = env.GRANTTAP_ANTIGRAVITY_BIN;
  const candidates = override ? [override] : [executableOnPath("agy", env), join(home, ".local", "bin", "agy")];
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
