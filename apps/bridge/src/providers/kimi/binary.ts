import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { executableOnPath } from "../claude-bin";

/** Kimi Code's data folder: `KIMI_CODE_HOME`, otherwise `~/.kimi-code`. */
export function kimiHome(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return env.KIMI_CODE_HOME || join(home, ".kimi-code");
}

/** The installed `kimi`: an override, PATH, then the official installer's `~/.kimi-code/bin`. */
export function kimiBinary(env: NodeJS.ProcessEnv = process.env, home = homedir()): string | undefined {
  const override = env.GRANTTAP_KIMI_BIN;
  const installer = env.KIMI_INSTALL_DIR || join(home, ".kimi-code", "bin");
  const candidates = override ? [override] : [executableOnPath("kimi", env, [installer])];
  for (const path of candidates) {
    if (!path) continue;
    try {
      if (!statSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch { /* Not installed here. */ }
  }
  return undefined;
}
