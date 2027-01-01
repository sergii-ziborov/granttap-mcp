import { admittedRoomFetch } from '../managed-admission';
import { createHash } from "node:crypto";
import { seal, peerPublicKeys } from "../../../../packages/core/crypto";
import { phoneWatch } from "../phone-watch";
import { controllerPeerGate } from "../pairing/controllers";
import type { PeerConfig } from "../../../../packages/core/relay-client";
import { MAX_CANDIDATES, type EndpointCandidate } from "./local-endpoint/candidates";

/** What this computer's own endpoint announces: its addresses and the SHA-256 of its TLS certificate. */
export type LocalAnnouncement = { candidates: EndpointCandidate[]; tlsSha256: string };
export type DirectEndpointRecordV2 = {
  schema: "granttap.direct-endpoint.v2"; room: string; expiresAt: number;
  candidates: EndpointCandidate[]; tlsSha256: string;
};

const RECORD_TTL_MS = 10 * 60 * 1_000;
const MAX_URL_LENGTH = 512;
// The directory accepts at most 12 000 bytes of JSON and phones open at most 8 192 bytes of box.
const MAX_BODY_BYTES = 12_000;
const MAX_BOX_BYTES = 8_192;
const KINDS = new Set(["lan", "ipv6", "tailscale", "explicit"]);

/** v1 keeps its original recipient id; v2 sits beside it so old phones keep reading v1. */
export function endpointRecipient(controllerPublicKey: string, machinePublicKey: string, version: 1 | 2): string {
  const base = `${controllerPublicKey}:${machinePublicKey}`;
  return createHash("sha256").update(version === 1 ? base : `${base}:v2`).digest("hex");
}

function boundedCandidate(item: EndpointCandidate): boolean {
  if (!KINDS.has(item.kind) || typeof item.url !== "string" || item.url.length > MAX_URL_LENGTH) return false;
  try { return new URL(item.url).protocol === "wss:"; } catch { return false; }
}

export function directEndpointRecordV2(room: string, expiresAt: number, local: LocalAnnouncement): DirectEndpointRecordV2 {
  if (!/^[0-9a-f]{64}$/.test(local.tlsSha256)) throw new Error("Invalid TLS certificate fingerprint");
  const candidates = local.candidates.filter(boundedCandidate).slice(0, MAX_CANDIDATES)
    .map(({ url, kind }) => ({ url, kind }));
  return { schema: "granttap.direct-endpoint.v2", room, expiresAt, candidates, tlsSha256: local.tlsSha256 };
}

/** Old phones read one `relayUrl`: the configured endpoint when there is one, else the first candidate. */
export function legacyRelayUrl(candidates: EndpointCandidate[]): string | undefined {
  return (candidates.find((item) => item.kind === "explicit") ?? candidates[0])?.url;
}

function loopback(relayUrl: string): boolean {
  try { return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(relayUrl).hostname); } catch { return true; }
}

function sealedBody(payload: unknown, peer: string, config: PeerConfig, expiresAt: number): string {
  const sealed = seal(payload, peer, config.mySecretKey);
  const body = JSON.stringify({ ...sealed, expiresAt });
  if (body.length > MAX_BODY_BYTES || Buffer.from(sealed.box, "base64").length > MAX_BOX_BYTES) {
    throw new Error("Endpoint announcement exceeds the directory limit");
  }
  return body;
}

/**
 * Publishes, per approved controller, records only that controller can open. With `local` (this computer's own
 * endpoint) that is a v2 record and a v1 record for older phones; otherwise the v1 record for `relayUrl`.
 */
export async function publishEndpoint(config: PeerConfig, fetcher: typeof fetch = fetch, now = Date.now(),
  local?: LocalAnnouncement | null): Promise<void> {
  if (!config.directoryUrl || config.role !== "machine" || !config.pushAuth) return;
  // Without an announcement a loopback route belongs to a process that does not own the endpoint.
  if (!local && loopback(config.relayUrl)) return;
  const transport = admittedRoomFetch(config, fetcher);
  const base = new URL(config.directoryUrl);
  if (base.protocol === "wss:") base.protocol = "https:";
  if (base.protocol === "ws:") base.protocol = "http:";
  base.pathname = "/endpoint";
  const expiresAt = now + RECORD_TTL_MS;
  const v2 = local ? directEndpointRecordV2(config.room, expiresAt, local) : null;
  const relayUrl = v2 ? legacyRelayUrl(v2.candidates) : config.relayUrl;
  for (const peer of peerPublicKeys(config.peerPublicKey, config.extraPeerPublicKeys).filter(controllerPeerGate(config))) {
    const records: [string, unknown][] = [];
    if (v2) records.push([endpointRecipient(peer, config.myPublicKey, 2), v2]);
    if (relayUrl) records.push([endpointRecipient(peer, config.myPublicKey, 1),
      { schema: "granttap.direct-endpoint.v1", relayUrl, room: config.room, expiresAt }]);
    for (const [recipient, payload] of records) {
      const url = new URL(base);
      url.searchParams.set("room", config.room);
      url.searchParams.set("recipient", recipient);
      const response = await transport(url, { method: "PUT", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${config.pushAuth}`, "Content-Type": "application/json" },
        body: sealedBody(payload, peer, config, expiresAt) });
      if (!response.ok) throw new Error("Endpoint directory refused the announcement");
    }
  }
}

type Publish = (config: PeerConfig, local?: LocalAnnouncement | null) => Promise<void>;
const REFRESH_MS = 60_000;
/** A record lives ten minutes. Without a phone it is only kept alive, so that the phone finds this computer again. */
const AWAY_REFRESH_MS = 8 * 60_000;

/**
 * One check: announce when the addresses or certificate changed, or a minute after the last announcement.
 * Returns whether it announced. A source that answers null (not listening) announces nothing.
 */
export function endpointPublishCycle(config: PeerConfig, local?: () => Promise<LocalAnnouncement | null>,
  publish: Publish = (cfg, announcement) => publishEndpoint(cfg, fetch, Date.now(), announcement),
  away: () => boolean = () => phoneWatch.away) {
  let lastKey = "", lastAt = Number.NEGATIVE_INFINITY;
  return async (now = Date.now()): Promise<boolean> => {
    const announcement = local ? await local() : undefined;
    if (local && !announcement) return false;
    const key = JSON.stringify(announcement ?? null);
    // A little early, so timer drift never skips a minute.
    if (key === lastKey && now - lastAt < (away() ? AWAY_REFRESH_MS : REFRESH_MS) - 5_000) return false;
    try { await publish(config, announcement); } catch { return false; }
    lastKey = key;
    lastAt = now;
    return true;
  };
}

/** Checks every 10 s with a local endpoint (network changes), otherwise every 60 s as before. */
export function startEndpointPublisher(config: PeerConfig, local?: () => Promise<LocalAnnouncement | null>): () => void {
  if (!config.directoryUrl) return () => {};
  const tick = endpointPublishCycle(config, local);
  let stopped = false;
  let busy = false;
  const run = async () => {
    if (stopped || busy) return;
    busy = true;
    try { await tick(); } catch { /* retry without changing transport */ } finally { busy = false; }
  };
  void run();
  const timer = setInterval(() => void run(), local ? 10_000 : REFRESH_MS);
  timer.unref();
  return () => { stopped = true; clearInterval(timer); };
}
