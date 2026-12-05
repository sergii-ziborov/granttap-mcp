import type { SessionsStatus } from "../../../../../packages/protocol/schema";
import type { RuntimeConfig } from "../../config";
import { antigravityBinary } from "./binary";

/** Keep the strict legacy preference object readable by older clients. */
export function antigravityCatalogStatus(settings: RuntimeConfig["providerSettings"]):
  Pick<SessionsStatus, "providerSettings" | "antigravityAvailable"> {
  const { antigravity, ...providerSettings } = settings;
  return { providerSettings, antigravityAvailable: antigravity !== false && !!antigravityBinary() };
}
