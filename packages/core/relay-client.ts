import { retainedPayloadOptions } from "./retained-state";
import { repeatedWhole, RetainedStateLedger } from "./retained-state/ledger";
/** Shared authenticated relay transport. See README.md for delivery and encryption boundaries. */
import WebSocket from "ws";
import { RelayTransport } from "./socket-lifecycle";
import { sendEncryptedPayload, priorityControlPayload, directLane, broadcastReach, heldForAbsence, PeerAudience,
  phoneWakeOptions }
  from "./outbound-scheduler";
import { openRelayMessage, parseRelayControl, waitForRelayPayload, type UnreadableFrame } from "./relay-inbound";
import { consumeTaskJobOffer, type TaskDispatchListener } from "./task-dispatch";
import { Payload, type Role } from "../protocol/schema";
import { clearSharedBoxKeys, peerPublicKeys } from "./crypto";
import type { PeerConfig, RelayClientOptions, SendOptions } from "./relay-client-types";
export type { PeerConfig, RelayClientOptions, SendOptions } from "./relay-client-types";
import { RelayMessageAcceptance } from "./replay-store";
import { sealEnvelope, sealSessionPayload } from "./relay-envelope";
export { sealEnvelope } from "./relay-envelope";
/** Return true only after this consumer has durably accepted the payload. */
type Listener = (p: Payload, peerPublicKey: string) => boolean | void | Promise<boolean | void>;

export class RelayClient extends RelayTransport {
  private recipientRouting = false;
  private retainedState = false;
  private listeners = new Set<Listener>();
  private taskDispatchListeners = new Set<TaskDispatchListener>();
  private taskOfferListeners = new Set<(control: unknown) => void | Promise<void>>();
  private readonly unreadableListeners = new Set<(frame: UnreadableFrame) => void>();
  private readonly sessionKeys = new Map<string, string>();
  private readonly replay: RelayMessageAcceptance;
  /** Read state this connection already handed to the relay, which replays it to joining phones. */
  private readonly retainedSent = new RetainedStateLedger();
  /** The phones a broadcast is sealed for: those that listen, not every key the pairing still accepts. */
  readonly audience = new PeerAudience({ allowed: key => this.peerIsAllowed(key),
    peers: () => peerPublicKeys(this.cfg.peerPublicKey, this.cfg.extraPeerPublicKeys),
    presence: () => this.opts.peerPresence?.(), joined: () => this.retainedSent.forget() });

  constructor(cfg: PeerConfig, opts: RelayClientOptions = {}) {
    super(cfg, opts);
    if (opts.onTaskDispatch) this.taskDispatchListeners.add(opts.onTaskDispatch);
    this.replay = new RelayMessageAcceptance(opts.replayPath);
  }

  /** Authenticated pairing room used to scope E2EE chat deep links. */
  get room(): string {
    return this.cfg.room;
  }

  private otherRole(): Role {
    return this.cfg.role === "machine" ? "phone" : "machine";
  }

  private peerIsAllowed(peerPublicKey: string): boolean {
    try { return this.opts.peerAllowed?.(peerPublicKey) ?? true; }
    catch { return false; }
  }

  /** The peers a broadcast is sealed for right now, so its answer can be held to them. */
  get authorizedPeers(): string[] {
    return peerPublicKeys(this.cfg.peerPublicKey, this.cfg.extraPeerPublicKeys).filter(key => this.peerIsAllowed(key));
  }

  protected resetNegotiation(): void {
    this.recipientRouting = false;
    this.retainedState = false;
    this.retainedSent.forget();
  }

  protected receivesTasks(): boolean {
    return this.taskDispatchListeners.size > 0 || this.taskOfferListeners.size > 0;
  }

  protected announce(): void {
    // The relay registers this socket from the envelope. The hello itself remains encrypted.
    void this.send({ type: "hello", role: this.cfg.role, deviceName: this.cfg.deviceName,
      createdAt: Date.now() }, "all").catch(() => {});
  }

  protected async onRaw(raw: string): Promise<void> {
    const control = parseRelayControl(raw) as { type?: string; recipientRouting?: boolean; retainedState?: boolean;
      retainedStateGroups?: boolean; ingressWindow?: number; received?: number } | null;
    if (control?.type === "relay.capabilities" && control.recipientRouting === true) {
      this.recipientRouting = true;
      this.retainedState = control.retainedState === true && control.retainedStateGroups === true;
      this.frames?.enableIngressWindow(control.ingressWindow);
      return;
    }
    if (control?.type === 'relay.ingress') {
      if (typeof control.received === 'number') this.frames?.acknowledgeIngress(control.received);
      return;
    }
    if (control?.type === "relay.task-job") {
      if (raw.length > 22_010_000) return;
      await consumeTaskJobOffer({ control, cfg: this.cfg, sessionKeys: this.sessionKeys,
        peerAllowed: key => this.peerIsAllowed(key), listeners: [...this.taskDispatchListeners] });
      await Promise.all([...this.taskOfferListeners].map(async listener => {
        try { await listener(control); } catch { /* A failed consumer leaves the durable job unclaimed. */ }
      }));
      return;
    }
    const opened = openRelayMessage(this.cfg, control, this.sessionKeys, key => this.peerIsAllowed(key), frame => {
      for (const listener of this.unreadableListeners) { try { listener(frame); } catch { /* a report never stops the socket */ } }
    });
    if (!opened || opened.payload.type === "task.dispatch") return;
    const { env, payload, peerPublicKey, fingerprint } = opened;
    this.audience.heardFrom(peerPublicKey);
    if (this.replay.hasAccepted(fingerprint)) {
      this.ackDelivery(env.deliveryId);
      return;
    }
    if (payload.type === "session.key.grant") {
      this.sessionKeys.set(payload.sessionId, payload.key);
    }
    if (!this.replay.begin(fingerprint)) return;
    try {
      const results = await Promise.all([...this.listeners].map(async (listener) => {
        try { return (await listener(payload, peerPublicKey)) === true; } catch { return false; }
      }));
      // Hello and key grants are completely consumed by RelayClient itself.
      const accepted = payload.type === "hello" || payload.type === "session.key.grant"
        || results.some(Boolean);
      if (!accepted) return;
      this.replay.accept(fingerprint);
      this.ackDelivery(env.deliveryId);
    } finally {
      this.replay.finish(fingerprint);
    }
  }

  private ackDelivery(deliveryId: string | undefined): void {
    if (deliveryId && this.ws?.readyState === WebSocket.OPEN) {
      void this.frames?.send(JSON.stringify({ type: "relay.ack", deliveryId }), true).catch(() => {});
    }
  }

  async send(
    payload: Payload,
    to: Role | "all" = this.otherRole(),
    options: SendOptions = {},
  ): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || !this.frames) throw new Error("relay not connected");
    if (this.holdsBack(payload, options)) return;
    options = phoneWakeOptions(payload, { ...retainedPayloadOptions(payload), ...options, retainedState: this.retainedState });
    if (options.peerPublicKey) {
      await this.sendToPeer(payload, options.peerPublicKey, options);
      return;
    }
    const reach = broadcastReach(payload, options);
    const audience = new Set(this.audience.peers(reach));
    if (reach === "following" && !audience.size) return; // every phone asks for this itself
    await sendEncryptedPayload(this.frames, this.cfg, key => audience.has(key),
      { payload, to, options: { ...options, recipientRouting: this.recipientRouting } });
    if (this.retainedState && repeatedWhole(payload)) this.retainedSent.remember(payload, to);
  }

  /** Add a newly issued controller without waiting for the monitor to restart. */
  addControllerPeer(peerPublicKey: string): void {
    if (this.cfg.role !== "machine" || !this.peerIsAllowed(peerPublicKey)) {
      throw new Error("controller peer is not authorized");
    }
    const peers = this.cfg.extraPeerPublicKeys ?? [];
    if (peerPublicKey !== this.cfg.peerPublicKey && !peers.includes(peerPublicKey)) {
      // A phone removed or evicted on disk no longer holds one of the sixteen places; the gate already
      // keeps it from every send, so it is only left out of the count.
      if (peers.filter(key => this.peerIsAllowed(key)).length >= 16) throw new Error("controller device limit reached");
      this.cfg.extraPeerPublicKeys = [...peers, peerPublicKey];
      // The relay holds no state for the new phone yet.
      this.retainedSent.forget();
    }
  }

  /** Keep a controller invitation visible only to the requesting phone key. */
  async sendToPeer(payload: Payload, peerPublicKey: string, options: SendOptions = {}): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error("relay not connected");
    if (!peerPublicKeys(this.cfg.peerPublicKey, this.cfg.extraPeerPublicKeys).includes(peerPublicKey)
      || !this.peerIsAllowed(peerPublicKey)) throw new Error("controller peer is not authorized");
    if (!this.frames) throw new Error("relay not connected");
    await this.frames.send(sealEnvelope({ ...this.cfg, peerPublicKey }, payload, this.otherRole(), { ...retainedPayloadOptions(payload), ...options, retainedState: this.retainedState, recipientRouting: this.recipientRouting }),
      directLane(payload, options));
  }

  setSessionKey(sessionId: string, key: string): void {
    this.sessionKeys.set(sessionId, key);
  }

  hasSessionKey(sessionId: string): boolean {
    return this.sessionKeys.has(sessionId);
  }

  /**
   * True when a broadcast of this exact read state already reached the relay on
   * this connection: the relay keeps it for every phone, so sending it again
   * would only spend upload. A reply to one phone is never skipped.
   */
  retainedUnchanged(payload: Payload, to: Role | "all" = this.otherRole(), peerPublicKey?: string): boolean {
    if (!this.retainedState || peerPublicKey) return false;
    this.audience.peers(broadcastReach(payload, {})); // a phone that just came back holds no current copy: everything goes again
    return this.retainedSent.unchanged(payload, to);
  }

  /** True while no phone is there; set by the process that watches phones (`heldForAbsence`). */
  replaceablePaused?: () => boolean;
  holdsBack(payload: Payload, options: SendOptions): boolean { return heldForAbsence(payload, options, this.replaceablePaused); }

  /** Add an independent authenticated-encryption layer for one task. */
  async sendSession(
    payload: Payload,
    sessionId: string,
    to: Role | "all" = this.otherRole(),
    options: SendOptions = {},
  ): Promise<void> {
    if (this.holdsBack(payload, options)) return;
    options = phoneWakeOptions(payload, options);
    await this.send(sealSessionPayload(payload, sessionId, this.sessionKeys.get(sessionId)), to, { ...retainedPayloadOptions(payload), ...options,
      urgent: options.urgent === true || priorityControlPayload(payload.type), reach: broadcastReach(payload, options) });
    if (this.retainedState && !options.peerPublicKey) this.retainedSent.remember(payload, to);
  }

  /** Register before connect so only durable receivers advertise task-job support. */
  onTaskDispatch(listener: TaskDispatchListener): () => void {
    this.taskDispatchListeners.add(listener);
    return () => { this.taskDispatchListeners.delete(listener); };
  }

  /** Raw offers are a separate lane; consumers must verify their own scoped peer ciphertext. */
  onTaskJobOffer(listener: (control: unknown) => void | Promise<void>): () => void {
    this.taskOfferListeners.add(listener);
    return () => { this.taskOfferListeners.delete(listener); };
  }

  /** Told of each frame an allowed peer sealed for this side that no consumer could read; see `UnreadableFrame`. */
  onUnreadable(listener: (frame: UnreadableFrame) => void): () => void {
    this.unreadableListeners.add(listener);
    return () => { this.unreadableListeners.delete(listener); };
  }

  onMessage(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /** Resolve with the first payload matching `pred`, or reject on timeout. */
  waitFor<T extends Payload>(pred: (p: Payload) => p is T, timeoutMs: number): Promise<T> {
    return waitForRelayPayload(listener => this.onMessage(listener), pred, timeoutMs);
  }

  close(): void {
    clearSharedBoxKeys();
    super.close();
  }

  get supportsRetainedState(): boolean {
    return this.retainedState;
  }
}
