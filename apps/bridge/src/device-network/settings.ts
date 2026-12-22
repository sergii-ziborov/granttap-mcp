import { existsSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { PeerConfig } from "../../../../packages/core/relay-client";
import { configDir } from "../config/runtime/paths";
import { writePrivateFile } from "../config/access/write-private";
import { gatherCandidates, type InterfaceTable } from "./local-endpoint/candidates";

/**
 * `directLocal`: this computer serves its own endpoint (the own relay on loopback behind a TLS listener on every
 * interface at `port`) and announces its addresses; `endpoint` is optional there and becomes one more candidate.
 */
export type NetworkMode = "managed" | "direct" | "selfHosted" | "directLocal";
export type NetworkSettings = {
  mode: NetworkMode;
  endpoint: string;
  port: number;
};

const MODES: NetworkMode[] = ["managed", "direct", "selfHosted", "directLocal"];
const settingsPath = () => join(configDir(), "device-network.json");
const defaultSettings: NetworkSettings = { mode: "managed", endpoint: "", port: 3201 };

export function normalizeNetworkEndpoint(value: string): string {
  const url = new URL(value);
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if ((url.protocol !== "wss:" && !(url.protocol === "ws:" && loopback))
    || url.username || url.password || url.search || url.hash || value.length > 2_048) {
    throw new Error("A TLS WebSocket endpoint without credentials, query or fragment is required");
  }
  return url.href.replace(/\/$/, "");
}

export function validateNetworkSettings(value: unknown): NetworkSettings {
  const input = value as Partial<NetworkSettings>;
  if (!input || !MODES.includes(input.mode as NetworkMode)
    || !Number.isInteger(input.port) || input.port! < 1 || input.port! > 65_535
    || typeof input.endpoint !== "string") throw new Error("Invalid device network settings");
  if (input.mode === "directLocal") {
    // The relay takes the next port on loopback.
    if (input.port! > 65_534) throw new Error("Choose a port below 65535 for this computer's endpoint");
    const endpoint = input.endpoint === "" ? "" : normalizeNetworkEndpoint(input.endpoint);
    if (endpoint.startsWith("ws:")) throw new Error("The address phones use must be a TLS WebSocket endpoint");
    return { mode: "directLocal", port: input.port!, endpoint };
  }
  return { mode: input.mode!, port: input.port!,
    endpoint: input.mode === "managed" ? "" : normalizeNetworkEndpoint(input.endpoint) };
}

export function readNetworkSettings(path = settingsPath()): NetworkSettings {
  if (!existsSync(path)) return { ...defaultSettings };
  return validateNetworkSettings(JSON.parse(readFileSync(path, "utf8")));
}

export function writeNetworkSettings(value: unknown, path = settingsPath()): NetworkSettings {
  const settings = validateNetworkSettings(value);
  writePrivateFile(path, JSON.stringify(settings, null, 2));
  return settings;
}

/** The loopback port the own relay listens on: next to the TLS listener in `directLocal`, else `port`. */
export function localRelayPort(settings: NetworkSettings): number {
  return settings.mode === "directLocal" ? settings.port + 1 : settings.port;
}

/** What this computer's own processes dial in `directLocal`: the relay on loopback, never the network. */
export function localRelayUrl(settings: NetworkSettings): string {
  return `ws://127.0.0.1:${localRelayPort(settings)}`;
}

/**
 * The phone half's address in `directLocal`: the configured endpoint, else the first gathered candidate. New
 * phones resolve the sealed v2 record from the directory instead; this keeps the pairing well formed.
 */
function phoneRelayUrl(settings: NetworkSettings, interfaces?: InterfaceTable): string {
  if (settings.endpoint) return settings.endpoint;
  return gatherCandidates({ interfaces: interfaces ?? networkInterfaces(), port: settings.port })[0]?.url ?? `wss://localhost:${settings.port}`;
}

/** Routing overlays pairing material; never overwrite room identity or key halves. */
export function applyNetworkRoute(config: PeerConfig, path = settingsPath(), interfaces?: InterfaceTable): PeerConfig {
  const settings = readNetworkSettings(path);
  if (settings.mode === "managed") return config;
  if (settings.mode === "directLocal") {
    return { ...config, directoryUrl: config.directoryUrl ?? config.relayUrl,
      relayUrl: config.role === "machine" ? localRelayUrl(settings) : phoneRelayUrl(settings, interfaces) };
  }
  return { ...config, relayUrl: settings.endpoint,
    directoryUrl: settings.mode === "direct" ? config.directoryUrl ?? config.relayUrl : undefined };
}
