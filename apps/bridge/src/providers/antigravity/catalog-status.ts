import type { SessionsStatus } from "../../../../../packages/protocol/schema";
import type { RuntimeConfig } from "../../config";
import { listAgentAccounts } from "../../agent-accounts/registry";
import { kimiAvailable } from "../kimi";
import { antigravityBinary } from "./binary";

/**
 * Keep the strict legacy preference object readable by older clients; newer agents get their own flags. An
 * Antigravity pod counts as Antigravity here: its chats run in the pod, with no agy on this computer needed.
 */
export function antigravityCatalogStatus(settings: RuntimeConfig["providerSettings"]):
  Pick<SessionsStatus, "providerSettings" | "antigravityAvailable" | "kimiAvailable"> {
  const { antigravity, kimi: _kimi, ...providerSettings } = settings;
  return { providerSettings, antigravityAvailable: antigravity !== false
    && (!!antigravityBinary() || listAgentAccounts().some(account => account.agent === "antigravity")),
    kimiAvailable: kimiAvailable(settings) };
}
