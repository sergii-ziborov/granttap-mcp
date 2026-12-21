import type { SessionsStatus } from "../../../../../packages/protocol/schema";
import type { RuntimeConfig } from "../../config";
import { kimiAvailable } from "../kimi";
import { antigravityBinary } from "./binary";

/** Keep the strict legacy preference object readable by older clients; newer agents get their own flags. */
export function antigravityCatalogStatus(settings: RuntimeConfig["providerSettings"]):
  Pick<SessionsStatus, "providerSettings" | "antigravityAvailable" | "kimiAvailable"> {
  const { antigravity, kimi: _kimi, ...providerSettings } = settings;
  return { providerSettings, antigravityAvailable: antigravity !== false && !!antigravityBinary(),
    kimiAvailable: kimiAvailable(settings) };
}
