import WebSocket from "ws";
import type { PeerConfig, RelayClientOptions } from "../../relay-client-types";
import { OutboundFrameQueue } from "../../outbound-scheduler";
import { ManagedRelayLease } from "../managed-relay-lease";
import { RelaySocketHealth } from "../relay-socket-health";
import { RelayReconnectBackoff } from "../reconnect-backoff";
import { RelayConnectionNotifications } from "../connection-notifications";
import { relayUpgradeHeaders } from "../upgrade-headers";
import { RelayLinkWatch, type LinkStuckReport } from "../link-watch";

/** The hosted directory has no data socket. Check the destination before any admission request. */
function directSocketAddress(address: string): URL | undefined {
  const url = URL.parse(address);
  if (!url || url.hostname.replace(/\.+$/, "") === "relay.granttap.com") return undefined;
  return url;
}

/** One socket generation owns its frame queue, health checks, lease and retry timing. */
export abstract class RelayTransport {
  protected ws?: WebSocket;
  protected frames?: OutboundFrameQueue;
  private readonly connections = new RelayConnectionNotifications();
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

  protected constructor(protected readonly cfg: PeerConfig, protected readonly opts: RelayClientOptions) {
    this.reconnect = new RelayReconnectBackoff(opts.minReconnectMs, opts.maxReconnectMs);
  }

  protected abstract resetNegotiation(): void;
  protected abstract receivesTasks(): boolean;
  protected abstract announce(): void;
  protected abstract onRaw(raw: string): Promise<void>;

  connect(timeoutMs = 10_000): Promise<void> {
    if (this.isConnected) return Promise.resolve();
    if (this.connectPromise) return this.connectPromise;
    const url = directSocketAddress(this.cfg.relayUrl);
    if (!url) return Promise.reject(new Error("GrantTap needs a reachable direct address for this computer."));
    if (this.reconnectTimer) return Promise.reject(new Error('Relay reconnect is waiting for its retry window.'));

    this.intentionalClose = false;
    this.resetNegotiation();
    const pending = Promise.resolve().then(() => this.opts.upgradeHeaders?.() ?? {})
      .catch(error => { this.noteAdmissionRefusal(error); throw error; })
      .then(headers => new Promise<void>((resolve, reject) => {
      // The room rides in the URL: the Cloudflare relay must pick a Durable
      // Object before the socket upgrades. The Node relay simply ignores it.
      url.searchParams.set("room", this.cfg.room);
      const ws = new WebSocket(
        url.toString(),
        { headers: relayUpgradeHeaders(this.cfg, headers, this.receivesTasks()) },
      );
      this.ws = ws;
      const frames = new OutboundFrameQueue(frame => new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) { reject(new Error("relay not connected")); return; }
        ws.send(frame, error => error ? reject(error) : resolve());
      }), 6, {
        timeoutMs: this.opts.outboundStallMs ?? 30_000,
        onStall: () => {
          if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
          process.stderr.write("[relay] no outbound progress, replacing the stalled socket\n");
          ws.terminate();
        },
      });
      this.frames = frames;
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
        this.announce();
        resolve();
        this.connections.connected();
      });
      // One frame that fails to apply must not end the process; an unacknowledged one is redelivered.
      ws.on("message", (data: WebSocket.RawData) => {
        if (this.ws === ws) void this.onRaw(data.toString()).catch(() => {});
      });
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

  /** Use the normal retry path for a persistent connection after a local failure. */
  refreshConnection(): void {
    if (!this.opts.autoReconnect || this.intentionalClose || !this.isConnected) return;
    process.stderr.write("[relay] refreshing the monitor connection after local recovery\n");
    this.ws?.terminate();
  }

  close(): void {
    this.frames?.cancel();
    this.socketHealth.stop();
    this.admissionLease.stop();
    this.intentionalClose = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.ws?.close();
    this.ws = undefined;
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private scheduleReconnect(): void {
    if (!this.opts.autoReconnect || this.intentionalClose || this.reconnectTimer) return;
    if (!directSocketAddress(this.cfg.relayUrl)) return;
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
