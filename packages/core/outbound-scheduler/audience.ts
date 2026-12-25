import type { Payload } from "../../protocol/schema";
import type { SendOptions } from "../relay-client-types";

/**
 * A phone heard from within this window hears every broadcast. Each socket the phone app opens starts with
 * `hello`, and it opens one on every return to the foreground, so a phone in use speaks many times a day;
 * the pairing already calls a phone silent this long idle enough to give up its place (`EVICTION_IDLE_HOURS`).
 */
export const LISTENING_WINDOW_MS = 24 * 3_600_000;

/**
 * Who a broadcast is sealed for. `listening`: catalogs, heartbeats, chat heads, Mesh, load, pictures and every
 * other replaceable or live update. `reachable`: approvals and anything sent with `wake`, which a phone in a
 * pocket must be woken for, so they go to every phone the pairing accepts. `following`: load and transcripts, for
 * the listening phones that do not ask for them themselves (`computer.check`, `chats.read`). Local only; never
 * serialized.
 */
export type BroadcastReach = "listening" | "following" | "reachable";

/** What this computer knows of its phones' activity, read once for one broadcast. */
export type PeerPresence = {
  /** The first pairing as the pairing names it now; it hears every broadcast. */
  primary?: string;
  /** When the phone last reached this computer, through any process; null when never recorded. */
  lastSeenAt: (peerPublicKey: string) => number | null;
};

/**
 * The relay turns `wake` into an APNs alert, "An agent is waiting for an authenticated decision", that names no
 * request, so tapping it for a status line, a delay notice or a Task result opened nothing. Only a decision the
 * person must make now raises it: an approval, a question, a sign-in. The rest still reaches every phone ahead of
 * catalogs and is read when GrantTap next opens.
 */
export function decisionWake(payload: Payload): boolean {
  return payload.type === "approval.request" || payload.type === "signin.request"
    || (payload.type === "agent.event" && payload.kind === "question");
}

/** `wake` kept for decisions only; a sealed session payload was already judged on its plaintext. */
export function phoneWakeOptions(payload: Payload, options: SendOptions): SendOptions {
  if (!options.wake || payload.type === "session.sealed" || decisionWake(payload)) return options;
  return { ...options, wake: undefined, reach: options.reach ?? "reachable", urgent: true };
}

/** A replaceable report for phones that are away is not sent: they ask, or are sent a newer one, when back. */
export function heldForAbsence(payload: Payload, options: SendOptions, away?: () => boolean): boolean {
  return options.reliable === false && !options.peerPublicKey && payload.type !== "machine.heartbeat" && away?.() === true;
}

export function broadcastReach(payload: Payload, options: SendOptions): BroadcastReach {
  if (options.reach) return options.reach;
  if (options.wake === true || payload.type.startsWith("approval.")) return "reachable";
  return payload.type === "machine.load" || payload.type === "session.activity" ? "following" : "listening";
}

/**
 * The phones a broadcast reaches. `reachable`: every peer, as before; a question sealed for no phone that could
 * answer it blocks an agent until it times out, and approvals are rare and small. `listening`: the first pairing,
 * and a phone heard from within the window, in any process or on this connection. Without presence (a phone-side
 * client, or a computer that does not track it) every peer.
 */
export function broadcastAudience(peers: readonly string[], reach: BroadcastReach, presence: PeerPresence | undefined,
  heardAt: (peerPublicKey: string) => number | undefined, now: number): string[] {
  if (!presence || reach === "reachable") return [...peers];
  return peers.filter((key) => key === presence.primary
    || now - Math.max(presence.lastSeenAt(key) ?? -Infinity, heardAt(key) ?? -Infinity) < LISTENING_WINDOW_MS);
}

/**
 * The phones one relay connection's broadcasts reach right now. A phone that speaks is heard here at once, before
 * any listener records it on disk (and even when that write fails), so the answer to its first request reaches it.
 * A phone joining the listening set gets the read state again: the relay holds no current copy for it.
 */
export class PeerAudience {
  private readonly heard = new Map<string, number>();
  private listening = new Set<string>();
  private following = new Set<string>();
  private readonly asking = new Set<string>();

  constructor(private readonly source: {
    peers: () => string[];
    allowed: (peerPublicKey: string) => boolean;
    presence: () => PeerPresence | undefined;
    joined: () => void;
    now?: () => number;
  }) {}

  heardFrom(peerPublicKey: string): void {
    this.heard.set(peerPublicKey, (this.source.now ?? Date.now)());
  }

  /** A phone that asks for load and transcripts itself is sent neither unasked. */
  asksItself(peerPublicKey: string, asks: boolean): void {
    if (asks) this.asking.add(peerPublicKey); else this.asking.delete(peerPublicKey);
  }

  peers(reach: BroadcastReach): string[] {
    if (reach !== "following") return this.audience(reach);
    const peers = this.audience("listening").filter((key) => !this.asking.has(key));
    if (peers.some((key) => !this.following.has(key))) this.source.joined();
    this.following = new Set(peers);
    return peers;
  }

  /** Whether any phone still waits for load and transcripts to be sent unasked. */
  get hasFollowers(): boolean { return this.peers("following").length > 0; }

  private audience(reach: "listening" | "reachable"): string[] {
    const keys = this.source.peers();
    let presence: PeerPresence | undefined;
    try { presence = this.source.presence(); } catch { presence = undefined; }
    const audience = broadcastAudience(keys, reach, presence, (key) => this.heard.get(key), (this.source.now ?? Date.now)())
      .filter((key) => this.source.allowed(key));
    // A pairing whose first phone is gone and no other has been heard keeps every authorized phone, as before.
    const peers = audience.length ? audience : keys.filter((key) => this.source.allowed(key));
    if (reach === "listening") {
      if (peers.some((key) => !this.listening.has(key))) this.source.joined();
      this.listening = new Set(peers);
    }
    return peers;
  }
}
