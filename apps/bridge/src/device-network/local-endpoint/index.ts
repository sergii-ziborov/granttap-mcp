import { networkInterfaces } from "node:os";
import type { PeerConfig } from "../../../../../packages/core/relay-client";
import { OwnRelay } from "../own-relay";
import { localRelayPort, readNetworkSettings, type NetworkSettings } from "../settings";
import { startEndpointPublisher, type LocalAnnouncement } from "../directory";
import { gatherCandidates, tailscaleDnsName, type EndpointCandidate, type InterfaceTable } from "./candidates";
import { loadEndpointIdentity, type EndpointIdentity } from "./certificate";
import { startTlsFront, type TlsFront, type TlsFrontOptions } from "./tls-front";
import { validRoomAccess, type RoomAccess } from "./room-gate";
import { localEndpointStatusPath, writeLocalEndpointRecord } from "./status";

export type LocalEndpointDeps = {
  relay?: { installed(): boolean; install(): Promise<void>; start(port: number): Promise<void> };
  identity?: () => EndpointIdentity;
  front?: (options: TlsFrontOptions) => Promise<TlsFront>;
  interfaces?: () => InterfaceTable;
  tailscale?: () => Promise<string | null>;
  statusPath?: string;
  log?: (line: string) => void;
  now?: () => number;
};
export type LocalEndpoint = {
  /** Settles once the endpoint listens or has recorded why it cannot. */
  ready: Promise<void>;
  /** Null until it listens: nothing is announced for an endpoint phones cannot reach. */
  announcement(): Promise<LocalAnnouncement | null>;
  stop(): Promise<void>;
};

const TAILSCALE_TTL_MS = 5 * 60_000;

function safeMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes("PRIVATE KEY") ? "The endpoint could not start" : text.slice(0, 300);
}

/** Every interface, both address families; a computer without IPv6 falls back to IPv4 only. */
async function listenEverywhere(start: (options: TlsFrontOptions) => Promise<TlsFront>,
  options: Omit<TlsFrontOptions, "host">): Promise<TlsFront> {
  try { return await start({ ...options, host: "::" }); } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EAFNOSUPPORT" && code !== "EADDRNOTAVAIL") throw error;
    return start({ ...options, host: "0.0.0.0" });
  }
}

/**
 * `directLocal`: runs the own relay on loopback, a TLS listener for it on every interface, and reports the
 * addresses phones may try. The monitor keeps its own link on loopback; the private key never leaves the
 * config folder and is never logged.
 */
export function startLocalEndpoint(settings: NetworkSettings, access: Partial<RoomAccess>,
  deps: LocalEndpointDeps = {}): LocalEndpoint {
  const now = deps.now ?? Date.now;
  const statusPath = deps.statusPath ?? localEndpointStatusPath();
  const relayPort = localRelayPort(settings);
  const interfaces = deps.interfaces ?? (() => networkInterfaces() as InterfaceTable);
  const tailscale = deps.tailscale ?? (() => tailscaleDnsName());
  let front: TlsFront | null = null;
  let tlsSha256: string | null = null;
  let stopped = false;
  let reported = "";
  let tailscaleName: { value: string | null; at: number } | null = null;

  const report = (listening: boolean, candidates: EndpointCandidate[], error?: string) => {
    writeLocalEndpointRecord({ pid: process.pid, listening, port: settings.port, relayPort, tlsSha256, candidates,
      ...(error ? { error } : {}), updatedAt: now() }, statusPath);
  };

  const ready = (async () => {
    try {
      // Without the room credential the listener could not tell a phone from anyone else on the network.
      if (!validRoomAccess(access)) throw new Error("This pairing has no room credential; pair this computer again");
      const identity = (deps.identity ?? (() => loadEndpointIdentity()))();
      tlsSha256 = identity.tlsSha256;
      const relay = deps.relay ?? new OwnRelay();
      // First use installs the pinned relay; a computer on an earlier pin is upgraded in place.
      if (!relay.installed()) await relay.install();
      await relay.start(relayPort);
      const started = await listenEverywhere(deps.front ?? startTlsFront, { key: identity.key, cert: identity.cert,
        port: settings.port, targetPort: relayPort, access: { room: access.room, credential: access.credential } });
      if (stopped) { await started.close(); return; }
      front = started;
      report(true, []);
      deps.log?.(`this computer's endpoint listens on port ${settings.port} (TLS SHA-256 ${tlsSha256})`);
    } catch (error) {
      report(false, [], safeMessage(error));
      deps.log?.(`this computer's endpoint is not listening: ${safeMessage(error)}`);
    }
  })();

  const magicDns = async (candidates: EndpointCandidate[]): Promise<string | null> => {
    if (!candidates.some((item) => item.kind === "tailscale")) return null;
    if (!tailscaleName || now() - tailscaleName.at >= TAILSCALE_TTL_MS) {
      tailscaleName = { value: await tailscale().catch(() => null), at: now() };
    }
    return tailscaleName.value;
  };

  return {
    ready,
    async announcement() {
      if (!front || !tlsSha256 || stopped) return null;
      const input = { interfaces: interfaces(), port: settings.port, explicit: settings.endpoint };
      const candidates = gatherCandidates({ ...input, tailscaleName: await magicDns(gatherCandidates(input)) });
      const key = JSON.stringify(candidates);
      if (key !== reported) { report(true, candidates); reported = key; }
      return { candidates, tlsSha256 };
    },
    async stop() {
      stopped = true;
      await ready;
      if (!front) return;
      await front.close();
      front = null;
      report(false, []);
    },
  };
}

/**
 * Monitor wiring. In `directLocal` the primary (installed) monitor serves the endpoint and announces it; any
 * other monitor or mode publishes as before (and never announces a loopback route).
 */
export function startDeviceNetwork(config: PeerConfig, primary: boolean, log: (line: string) => void): () => void {
  const settings = readNetworkSettings();
  const endpoint = settings.mode === "directLocal" && primary ? startLocalEndpoint(settings,
    { room: config.room, credential: config.pushAuth }, { log }) : null;
  const stopPublisher = startEndpointPublisher(config, endpoint ? () => endpoint.announcement() : undefined);
  return () => { stopPublisher(); void endpoint?.stop(); };
}
