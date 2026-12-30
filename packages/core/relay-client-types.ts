import type { TaskDispatchListener } from "./task-dispatch";
import type { BroadcastReach, PeerPresence } from "./outbound-scheduler/audience";
import type { Role } from "../protocol/schema";

/** Public pairing material for one encrypted machine/phone endpoint. */
export type PeerConfig = {
  relayUrl: string;
  room: string;
  role: Role;
  deviceName: string;
  senderId: string;
  myPublicKey: string;
  mySecretKey: string;
  peerPublicKey: string;
  /** Additional approved peer keys in this room. Each peer keeps its own secret key. */
  extraPeerPublicKeys?: string[];
  /** Relay-only random credential for push-token registration; never an E2EE key. */
  pushAuth?: string;
  /** Address discovery only; direct message traffic uses relayUrl. */
  directoryUrl?: string;
};

/** Persistent processes reconnect in the background; one-shot hooks leave this off. */
export type RelayClientOptions = {
  /** Durable job consumer; normal payload listeners never execute scheduled offers. */
  onTaskDispatch?: TaskDispatchListener;
  /** Fresh managed admission at each socket upgrade; own relays need no ticket. */
  upgradeHeaders?: () => Promise<Record<string, string>>;
  /** Verified server lease deadline, refreshed without reconnecting the socket. */
  connectionLeaseExpiresAt?: () => number | null;
  autoReconnect?: boolean;
  minReconnectMs?: number;
  maxReconnectMs?: number;
  /**
   * How often to ask the relay to prove the socket is still alive, and how long
   * to wait for the answer. A laptop that changes network leaves its socket
   * half-open: no close arrives, `readyState` stays OPEN, and nothing schedules
   * a reconnect — the computer believes it is online while the phone has
   * already been told it is not.
   */
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  /** How long queued writes can be blocked without progress, independently of WebSocket pongs. */
  outboundStallMs?: number;
  /** Durable ciphertext fingerprints so a restart cannot replay a consumed box. */
  replayPath?: string;
  /** Refuse a revoked or expired controller before handling or sending payloads. */
  peerAllowed?: (peerPublicKey: string) => boolean;
  /**
   * The phones' recent activity, read once per broadcast, so a broadcast is sealed only for phones that
   * listen (`outbound-scheduler/audience.ts`). Absent: every authorized peer hears every broadcast.
   */
  peerPresence?: () => PeerPresence | undefined;
};

export type SendOptions = {
  /** Local scheduling only; never serialized into relay routing metadata. */
  urgent?: boolean;
  /** Negotiated opaque latest-state replay, independent of delivery ACKs. */
  retainedState?: boolean;
  stateKey?: string;
  stateGroup?: string;
  stateRevision?: number;
  statePriority?: 0 | 1 | 2 | 3;
  /** Set by negotiated RelayClient transport; absent for older relays. */
  recipientRouting?: boolean;
  /** Reply only to the authenticated requester; absent means all authorized peers. */
  peerPublicKey?: string;
  /** Delivery lifetime for relay hold queues. Omit only for non-expiring hello packets. */
  ttlMs?: number;
  deliveryId?: string;
  /**
   * Periodic snapshots are replaceable and must not enter the durable mailbox.
   *
   * Without this, every catalog tick was queued until the phone acknowledged
   * it, so a backlog of superseded snapshots delayed the current one and the
   * computer looked offline while it was busily publishing.
   */
  reliable?: boolean;
  /** Ask the relay for a content-neutral APNs wake. Never carries a message kind. */
  wake?: boolean;
  /**
   * Local only: which phones a broadcast reaches. Absent, it follows the payload (approvals and `wake`
   * reach every phone the pairing accepts, the rest only phones that listen); a key grant takes its payload's.
   */
  reach?: BroadcastReach;
};
