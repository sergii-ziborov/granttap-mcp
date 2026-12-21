import { readFileSync } from "node:fs";
import { join } from "node:path";
import { kimiHome } from "./binary";

export type KimiAuthentication = "signed-in" | "signed-out" | "unknown";

function read(path: string): string | undefined {
  try { return readFileSync(path, "utf8"); } catch { return undefined; }
}

/**
 * Kimi Code has no status command. Its login keeps a token file (`credentials/kimi-code.json`); a revoked one stays as
 * a tombstone with `revoked_reason_code`. A key in `config.toml`, or a token in the system keyring, cannot be checked
 * without using it, so either reads as unknown. Only presence is read here; nothing leaves the computer.
 */
export function kimiAuthentication(env: NodeJS.ProcessEnv = process.env): KimiAuthentication {
  const home = kimiHome(env);
  const token = read(join(home, "credentials", "kimi-code.json"));
  if (token !== undefined) {
    try {
      const value = JSON.parse(token) as Record<string, unknown>;
      if (value.revoked_reason_code) return "signed-out";
      if (typeof value.refresh_token === "string" && value.refresh_token
        || typeof value.access_token === "string" && value.access_token) return "signed-in";
    } catch { return "unknown"; }
  }
  const config = read(join(home, "config.toml")) ?? "";
  return /^\s*(?:api_key(?:_env)?\s*=|storage\s*=\s*["']keyring["'])/m.test(config) ? "unknown" : "signed-out";
}
