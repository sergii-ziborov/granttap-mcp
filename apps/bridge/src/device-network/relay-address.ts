import type { PeerConfig } from "../../../../packages/core/relay-client";
import { DEFAULT_RELAY_URL, loadConfig, machineConfigPath, phonePairingPath, saveConfig } from "../config";
import { usesManagedRelay } from "../managed-admission";
import {
  applyNetworkRoute, normalizeNetworkEndpoint, readNetworkSettings, writeNetworkSettings,
} from "./settings";

/** `direct`: phones connect to this computer itself, and `address` is the relay that only holds its sealed address. */
export type RelayAddress = { kind: "granttap" | "own" | "direct"; address: string };

function saved(path: string): PeerConfig | null {
  try { return loadConfig(path); } catch { return null; }
}

/** The relay phones and this computer meet on: the saved pairing's after the device network's routing. */
export function effectiveRelayUrl(config: PeerConfig): string {
  return readNetworkSettings().mode === "directLocal" ? config.relayUrl : applyNetworkRoute(config).relayUrl;
}

export function currentRelay(): RelayAddress {
  const settings = readNetworkSettings();
  const machine = saved(machineConfigPath());
  if (settings.mode === "directLocal") return { kind: "direct", address: machine?.relayUrl ?? DEFAULT_RELAY_URL };
  const address = machine ? effectiveRelayUrl(machine)
    : settings.mode === "managed" ? DEFAULT_RELAY_URL : settings.endpoint;
  return { kind: usesManagedRelay(address) ? "granttap" : "own", address };
}

/** What a person types: a bare host or https:// address means the same server over wss://. */
export function relayAddressFrom(value: string): string {
  const text = value.trim();
  const candidate = /^https:\/\//i.test(text) ? text.replace(/^https/i, "wss")
    : text.includes("://") ? text : `wss://${text}`;
  let address: string;
  try { address = normalizeNetworkEndpoint(candidate); } catch {
    throw new Error("Enter your relay as wss://relay.example.com, without a user name, query or fragment");
  }
  // The phone app keeps a relay as an origin, so a path would work here and fail there.
  if (new URL(address).pathname !== "/") throw new Error("A relay address has no path: use wss://relay.example.com");
  return address;
}

export function isLoopbackRelay(address: string): boolean {
  return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(address).hostname);
}

/** A relay answers `GET /health` with `{ ok: true }`; anything else is not switched to. */
export async function checkRelay(address: string, request: typeof fetch = fetch): Promise<void> {
  const health = `${address.replace(/^ws/, "http")}/health`;
  let answer: { ok?: unknown } | null = null;
  try {
    const response = await request(health, { signal: AbortSignal.timeout(10_000), redirect: "error" });
    if (response.ok) answer = await response.json() as { ok?: unknown };
  } catch { /* reported below as one message */ }
  if (answer?.ok !== true) throw new Error(`No GrantTap relay answered at ${health}. Nothing was changed`);
}

/** Keeps the room, keys and paired phones; only where they meet changes. */
export async function chooseOwnRelay(value: string, request: typeof fetch = fetch): Promise<RelayAddress> {
  const address = relayAddressFrom(value);
  if (usesManagedRelay(address)) return chooseGrantTapRelay();
  await checkRelay(address, request);
  writeNetworkSettings({ mode: "selfHosted", endpoint: address, port: readNetworkSettings().port });
  return currentRelay();
}

export function chooseGrantTapRelay(): RelayAddress {
  writeNetworkSettings({ mode: "managed", endpoint: "", port: readNetworkSettings().port });
  // `granttap connect --relay` wrote its address into the pairing itself; both halves must agree.
  for (const path of [machineConfigPath(), phonePairingPath()]) {
    const config = saved(path);
    if (config && !usesManagedRelay(config.relayUrl)) saveConfig(path, { ...config, relayUrl: DEFAULT_RELAY_URL });
  }
  return currentRelay();
}
