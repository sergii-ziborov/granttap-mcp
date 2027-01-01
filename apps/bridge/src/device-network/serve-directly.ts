import { createServer } from "node:net";
import type { PeerConfig } from "../../../../packages/core/relay-client";
import { usesManagedRelay } from "../managed-admission";
import { readNetworkSettings, writeNetworkSettings, type NetworkSettings } from "./settings";

const FIRST_PORT = 3201;
const LAST_PORT = 3299;

function free(port: number, host: string): Promise<boolean> {
  return new Promise(resolve => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen({ port, host, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

/** Phones are served on `port` of every interface; the relay behind it takes `port + 1` on loopback. */
async function freePortPair(preferred: number, available = free): Promise<number> {
  const candidates = [preferred];
  for (let port = FIRST_PORT; port < LAST_PORT; port += 2) candidates.push(port);
  for (const port of candidates) {
    if (port < 65_535 && await available(port, "0.0.0.0") && await available(port + 1, "127.0.0.1")) return port;
  }
  return preferred;
}

/**
 * GrantTap's server carries sign-in and sealed addresses, never messages, so a computer still on the earlier
 * `managed` default would be reached by no phone. It starts serving phones itself. A relay of the person's
 * own, or any other choice they made, stays as it is.
 */
export async function serveDirectly(pairing: Pick<PeerConfig, "relayUrl">, primary: boolean,
  log: (line: string) => void, available = free): Promise<NetworkSettings> {
  const settings = readNetworkSettings();
  if (!primary || settings.mode !== "managed" || !usesManagedRelay(pairing.relayUrl)) return settings;
  const port = await freePortPair(settings.port, available);
  log(`phones now reach this computer directly, on port ${port}; GrantTap's server only holds its sealed address`);
  return writeNetworkSettings({ mode: "directLocal", endpoint: "", port });
}
