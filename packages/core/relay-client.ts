import { retainedPayloadOptions } from "./retained-state";
import { repeatedWhole, RetainedStateLedger } from "./retained-state/ledger";
/** Shared authenticated relay transport. See README.md for delivery and encryption boundaries. */
import WebSocket from "ws";
import { ManagedRelayLease, RelaySocketHealth, RelayReconnectBackoff, RelayConnectionNotifications, relayUpgradeHeaders } from "./socket-lifecycle";
import { RelayLinkWatch, type LinkStuckReport } from "./socket-lifecycle/link-watch";
import { OutboundFrameQueue, sendEncryptedPayload, priorityControlPayload, directLane, broadcastReach, heldForAbsence, PeerAudience,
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

export class RelayClient {
  private ws?: WebSocket;
  private recipientRouting = false;
  private retainedState = false;
  private frames?: OutboundFrameQueue;
  private listeners = new Set<Listener>();
  private readonly connections = new RelayConnectionNotifications();
  private taskDispatchListeners = new Set<TaskDispatchListener>();
  private taskOfferListeners = new Set<(control: unknown) => void | Promise<void>>();
  private intentionalClose = false;
  private connectPromise?: Promise<void>;
  private reconnectTimer?: NodeJS.Timeout;
  private readonly reconnect: RelayReconnectBackoff;
  private readonly socketHealth = new RelaySocketHealth();
  private readonly admissionLease = new ManagedRelayLease();
  private readonly linkStuckListeners = new Set<(report: LinkStuckReport) => void>();
  private readonly linkWatch = new RelayLinkWatch({ onStuck: report => {
    for (const listener of this.linkStuckListeners) { try { listener(report); } catch { /* the watch outlives a listener */ } }
  } });
  private readonly refusalLoggedAt = new Map<string, number>();
  private readonly unreadableListeners = new Set<(frame: UnreadableFrame) => void>();
  private readonly sessionKeys = new Map<string, string>();
  private readonly replay: RelayMessageAcceptance;
  /** Read state this connection already handed to the relay, which replays it to joining phones. */
  private readonly retainedSent = new RetainedStateLedger();
  /** The phones a broadcast is sealed for: those that listen, not every key the pairing still accepts. */
  readonly audience = new PeerAudience({ allowed: key => this.peerIsAllowed(key),
    peers: () => peerPublicKeys(this.cfg.peerPublicKey, this.cfg.extraPeerPublicKeys),
    presence: () => this.opts.peerPresence?.(), joined: () => this.retainedSent.forget() });

  constructor(
    private readonly cfg: PeerConfig,
    private readonly opts: RelayClientOptions = {},
  ) {
    this.reconnect = new RelayReconnectBackoff(opts.minReconnectMs, opts.maxReconnectMs);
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

  connect(timeoutMs = 10_000): Promise<void> {
    if (this.isConnected) return Promise.resolve();
    if (this.connectPromise) return this.connectPromise;
    if (this.reconnectTimer) return Promise.reject(new Error('Relay reconnect is waiting for its retry window.'));

    this.intentionalClose = false;
    this.recipientRouting = false;
    this.retainedState = false;
    const pending = Promise.resolve().then(() => this.opts.upgradeHeaders?.() ?? {})
      .catch(error => { this.noteAdmissionRefusal(error); throw error; })
      .then(headers => new Promise<void>((resolve, reject) => {
      // The room rides in the URL: the Cloudflare relay must pick a Durable
      // Object before the socket upgrades. The Node relay simply ignores it.
      const url = new URL(this.cfg.relayUrl);
      url.searchParams.set("room", this.cfg.room);
      const ws = new WebSocket(
        url.toString(),
        { headers: relayUpgradeHeaders(this.cfg, headers, this.taskDispatchListeners.size > 0 || this.taskOfferListeners.size > 0) },
      );
      this.ws = ws;
      const frames = new OutboundFrameQueue(frame => new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) { reject(new Error("relay not connected")); return; }
        ws.send(frame, error => error ? reject(error) : resolve());
      }));
      this.frames = frames;
      this.retainedSent.forget();
      let opened = false, openedAt: number | undefined;
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`relay connect timeout (${this.cfg.relayUrl})`));
      }, timeoutMs);

      ws.on("open", () => {
        opened = true;
        this.linkWatch.opened();
        clearTimeout(timer);
        openedAt = Date.now();
        this.socketHealth.start(ws, this.opts.pingIntervalMs ?? 20_000, this.opts.pongTimeoutMs);
        this.admissionLease.start(ws, this.opts);
        // Announce ourselves. The envelope's cleartext (room, from) is what the
        // relay uses to register this socket; the Hello body stays encrypted.
        void this
          .send(
            { type: "hello", role: this.cfg.role, deviceName: this.cfg.deviceName, createdAt: Date.now() },
            "all",
          )
          .catch(() => {});
        resolve();
        this.connections.connected();
      });
      // One frame that fails to apply must not end the process; an unacknowledged one is redelivered.
      ws.on("message", (data: WebSocket.RawData) => void this.onRaw(data.toString()).catch(() => {}));
      ws.on('unexpected-response', (_request, response) => {
        this.reconnect.defer(response.headers['retry-after']);
        this.noteRefusal(response.statusCode, response.headers['x-hostwatch-client-limit']);
        response.resume(); ws.terminate();
        clearTimeout(timer); reject(new Error('Relay upgrade was not accepted.'));
      });
      ws.on("error", (err) => {
        clearTimeout(timer);
        if (!opened) { this.linkWatch.failed((err as NodeJS.ErrnoException).code ?? "connect error"); reject(err); }
      });
      ws.on("close", (code, reason) => {
        frames.cancel();
        clearTimeout(timer);
        this.socketHealth.stop(ws);
        this.admissionLease.stop(ws);
        if (this.ws === ws) { this.reconnect.closed(openedAt, code, reason.toString()); this.ws = undefined; }
        if (opened) this.linkWatch.closed(code, reason.toString().slice(0, 80));
        // The relay names why it closed; without this a refusal loop looked like an idle, online computer.
        if (opened && code !== 1000 && code !== 1001 && code !== 1005) {
          process.stderr.write(`[relay] connection closed: ${code} ${reason.toString().slice(0, 80)}\n`);
        }
        if (!opened) reject(new Error(`relay connection closed (${this.cfg.relayUrl})`));
        this.scheduleReconnect();
      });
    })).catch(error => { this.scheduleReconnect(); throw error; });
    this.connectPromise = pending.finally(() => {
      this.connectPromise = undefined;
    });
    return this.connectPromise;
  }

  private async onRaw(raw: string): Promise<void> {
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

  /** Told when this computer cannot stay on the relay; see `RelayLinkWatch`. */
  onLinkStuck(listener: (report: LinkStuckReport) => void): () => void {
    this.linkStuckListeners.add(listener);
    return () => { this.linkStuckListeners.delete(listener); };
  }

  /** A refused upgrade is a failure for the watch, and its reason is logged once per ten minutes. */
  private noteRefusal(status: number | undefined, limit: string | string[] | undefined): void {
    const reason = `${status ?? "?"} ${typeof limit === "string" && /^[a-z-]{1,40}$/.test(limit) ? limit : ""}`.trim();
    this.linkWatch.failed(reason);
    this.logRefusalOnce(reason, `[relay] upgrade refused: ${reason}`);
  }

  /**
   * An admission that failed before a socket existed (a signed-out or uncovered computer, an unreachable
   * account service) goes the same way as a refused upgrade: a failure for the watch, logged once per ten
   * minutes. It used to vanish, and every tool then said the computer was not paired.
   */
  private noteAdmissionRefusal(error: unknown): void {
    const said = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 160);
    const reason = `admission: ${said}`;
    this.linkWatch.failed(reason);
    this.logRefusalOnce(reason, `[relay] admission refused: ${said}`);
  }

  private logRefusalOnce(reason: string, line: string): void {
    const now = Date.now();
    if (now - (this.refusalLoggedAt.get(reason) ?? -Infinity) < 10 * 60_000) return;
    this.refusalLoggedAt.set(reason, now);
    process.stderr.write(`${line}\n`);
  }

  onConnected(listener: () => void | Promise<void>): () => void {
    return this.connections.subscribe(listener);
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
    this.frames?.cancel();
    this.socketHealth.stop();
    this.admissionLease.stop();
    this.intentionalClose = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.ws?.close();
    this.ws = undefined;
  }

  get supportsRetainedState(): boolean {
    return this.retainedState;
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private scheduleReconnect(): void {
    if (!this.opts.autoReconnect || this.intentionalClose || this.reconnectTimer) return;
    const delay = this.reconnect.delay();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connect().catch(() => {
        this.scheduleReconnect();
      });
    }, delay);
    this.reconnectTimer.unref?.();
  }
}
