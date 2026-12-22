import { connect as netConnect, type Socket } from "node:net";
import { createServer, type TLSSocket } from "node:tls";
import { admitsUpgrade, readRequestHead, type RoomAccess } from "./room-gate";

export type ConnectionLimits = {
  /** New connections one address may open per minute. */
  perAddressPerMinute: number;
  /** Open connections in all. */
  maxConcurrent: number;
  /** Open connections from one address. */
  maxPerAddress: number;
};
const DEFAULT_LIMITS: ConnectionLimits = { perAddressPerMinute: 60, maxConcurrent: 128, maxPerAddress: 16 };
const WINDOW_MS = 60_000;
const MAX_TRACKED = 4_096;

/** Bounds who may reach the relay's room protocol; refusals happen before any TLS work. */
export class ConnectionLimiter {
  private readonly addresses = new Map<string, { attempts: number[]; open: number }>();
  private total = 0;
  constructor(private readonly limits: ConnectionLimits = DEFAULT_LIMITS) {}

  get open(): number { return this.total; }
  get trackedAddresses(): number { return this.addresses.size; }

  admit(address: string, now = Date.now()): boolean {
    if (this.total >= this.limits.maxConcurrent) return false;
    let entry = this.addresses.get(address);
    if (!entry) {
      if (this.addresses.size >= MAX_TRACKED) this.prune(now);
      if (this.addresses.size >= MAX_TRACKED) return false;
      entry = { attempts: [], open: 0 };
      this.addresses.set(address, entry);
    }
    entry.attempts = entry.attempts.filter((at) => now - at < WINDOW_MS);
    if (entry.open >= this.limits.maxPerAddress || entry.attempts.length >= this.limits.perAddressPerMinute) return false;
    entry.attempts.push(now);
    entry.open += 1;
    this.total += 1;
    return true;
  }

  release(address: string): void {
    const entry = this.addresses.get(address);
    if (!entry || entry.open === 0) return;
    entry.open -= 1;
    this.total -= 1;
  }

  private prune(now: number): void {
    for (const [address, entry] of this.addresses) {
      if (entry.open === 0 && entry.attempts.every((at) => now - at >= WINDOW_MS)) this.addresses.delete(address);
    }
  }
}

export type TlsFrontOptions = {
  key: string;
  cert: string;
  /** Port on every interface; 0 picks a free one (tests). */
  port: number;
  /** "::" (all interfaces, both families), "0.0.0.0", or a single address in tests. */
  host: string;
  /** The relay's loopback port. Nothing but 127.0.0.1 is ever dialled. */
  targetPort: number;
  /** Only an upgrade to this room with its credential is ever passed to the relay. */
  access: RoomAccess;
  limits?: Partial<ConnectionLimits>;
};
export type TlsFront = { port: number; close(): Promise<void> };

const REFUSED = "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";

/** The relay is dialled only after the request head proved the room credential; its bytes go first, unchanged. */
async function pipeToRelay(client: TLSSocket, targetPort: number, access: RoomAccess): Promise<void> {
  const request = await readRequestHead(client);
  if (client.destroyed) return;
  if (!request || !admitsUpgrade(request.head, access)) { client.end(REFUSED); client.destroySoon(); return; }
  const relay = netConnect({ host: "127.0.0.1", port: targetPort });
  const end = () => { client.destroy(); relay.destroy(); };
  relay.setNoDelay(true);
  client.setNoDelay(true);
  client.on("error", end).on("close", end);
  relay.on("error", end).on("close", end);
  relay.write(request.bytes);
  client.pipe(relay);
  relay.pipe(client);
}

/**
 * Terminates TLS on all interfaces and passes only this room's authenticated WebSocket upgrades, unchanged, to
 * the relay on loopback. The relay checks the credential again; the rest of its HTTP surface is never reachable.
 */
export async function startTlsFront(options: TlsFrontOptions): Promise<TlsFront> {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const limiter = new ConnectionLimiter(limits);
  const open = new Set<Socket>();
  const server = createServer({ key: options.key, cert: options.cert, minVersion: "TLSv1.2",
    handshakeTimeout: 10_000, ALPNProtocols: ["http/1.1"] });
  server.maxConnections = limits.maxConcurrent;
  server.on("connection", (socket: Socket) => {
    const address = socket.remoteAddress?.replace(/^::ffff:/, "") ?? "unknown";
    if (!limiter.admit(address)) { socket.destroy(); return; }
    open.add(socket);
    socket.once("close", () => { open.delete(socket); limiter.release(address); });
    // A half-open or silent peer cannot hold a slot; the relay pings live sockets every 30 s.
    socket.setTimeout(120_000, () => socket.destroy());
  });
  server.on("secureConnection", (client: TLSSocket) => {
    client.on("error", () => client.destroy());
    void pipeToRelay(client, options.targetPort, options.access);
  });
  server.on("tlsClientError", (_error, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port: options.port, host: options.host, backlog: 64 }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  server.on("error", () => { /* per-connection failures are handled on each socket */ });
  return {
    port: (server.address() as { port: number }).port,
    close: () => new Promise<void>((resolve) => {
      for (const socket of open) socket.destroy();
      server.close(() => resolve());
    }),
  };
}
