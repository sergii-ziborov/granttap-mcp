import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writePrivateFile } from "../../config/access/write-private";
import { localRelayPort, type NetworkSettings } from "../settings";
import type { EndpointCandidate } from "./candidates";
import { certificateSha256, endpointDirectory } from "./certificate";

/** What the monitor that owns the endpoint reports; carries no key material. */
export type LocalEndpointRecord = {
  pid: number; listening: boolean; port: number; relayPort: number;
  tlsSha256: string | null; candidates: EndpointCandidate[]; error?: string; updatedAt: number;
};
export type LocalEndpointStatus = {
  enabled: boolean; listening: boolean; port: number; relayPort: number;
  tlsSha256: string | null; candidates: EndpointCandidate[]; error?: string; updatedAt?: number;
};

export const localEndpointStatusPath = () => join(endpointDirectory(), "local-endpoint.json");

export function writeLocalEndpointRecord(record: LocalEndpointRecord, path = localEndpointStatusPath()): void {
  writePrivateFile(path, JSON.stringify(record, null, 2));
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readRecord(path: string): LocalEndpointRecord | null {
  if (!existsSync(path)) return null;
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as LocalEndpointRecord;
    return Number.isSafeInteger(value.pid) && Number.isInteger(value.port) && Array.isArray(value.candidates)
      ? value : null;
  } catch { return null; }
}

function savedFingerprint(directory: string): string | null {
  try { return certificateSha256(readFileSync(join(directory, "endpoint-tls-cert.pem"), "utf8")); } catch { return null; }
}

/** For the desktop surface: listening only while the owning monitor lives and serves the configured port. */
export function readLocalEndpointStatus(settings: NetworkSettings, path = localEndpointStatusPath(),
  alive: (pid: number) => boolean = processAlive): LocalEndpointStatus {
  const enabled = settings.mode === "directLocal";
  const record = readRecord(path);
  const current = Boolean(record && enabled && record.port === settings.port && alive(record.pid));
  return {
    enabled,
    listening: current && record!.listening,
    port: settings.port,
    relayPort: localRelayPort(settings),
    tlsSha256: (current ? record!.tlsSha256 : null) ?? savedFingerprint(join(path, "..")),
    candidates: current ? record!.candidates : [],
    ...(current && record!.error ? { error: record!.error } : {}),
    ...(current ? { updatedAt: record!.updatedAt } : {}),
  };
}
