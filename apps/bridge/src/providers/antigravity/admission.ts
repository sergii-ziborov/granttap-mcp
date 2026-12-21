import { loadRuntimeConfig } from "../../config";
import { unenforceableRulesRefusal } from "../../project-policy/headless-admission";

export function antigravityRefusal(cwd: string, sessionId?: string): string | undefined {
  if (loadRuntimeConfig().providerSettings.antigravity === false) return "Google Antigravity is disabled in GrantTap Settings.";
  return unenforceableRulesRefusal(cwd, sessionId, "Google Antigravity");
}
