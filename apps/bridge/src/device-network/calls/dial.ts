import { connect, isIP, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import type { Call } from "./call";

const ATTEMPT_MS = 10_000;
const RETRY_MS = 250;

export type DialOptions = {
  /** This computer's own TLS listener; whatever arrives is handed to it unread. */
  listener: number;
  attemptMs?: number;
  ownAddress?: (address: string) => boolean;
  signal?: AbortSignal;
};

const bare = (address: string) => address.split("%")[0]!.toLowerCase();
function assigned(address: string): boolean {
  return Object.values(networkInterfaces()).some(entries => entries?.some(item => bare(item.address) === bare(address)));
}

/** One fixed-port connection. Both routers see an outgoing connection, so neither refuses the other side's. */
function attempt(from: { address: string; port: number }, localPort: number, localAddress: string | undefined,
  deadline: number, signal?: AbortSignal): Promise<Socket | null> {
  return new Promise(resolve => {
    let socket: Socket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (value: Socket | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(retry);
      clearTimeout(limit);
      signal?.removeEventListener("abort", abort);
      if (!value) socket?.destroy();
      resolve(value);
    };
    const abort = () => finish(null);
    const limit = setTimeout(abort, Math.max(0, deadline - Date.now()));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) return finish(null);
    const again = () => {
      const current = connect({ host: from.address, port: from.port, localPort, ...(localAddress ? { localAddress } : {}) });
      socket = current;
      current.once("connect", () => { current.removeAllListeners("error"); current.on("error", () => current.destroy()); finish(current); });
      current.once("error", () => { current.destroy(); if (!settled) retry = setTimeout(again, RETRY_MS); });
    };
    again();
  });
}

function handOver(outside: Socket, listener: number): void {
  const inside = connect({ host: "127.0.0.1", port: listener });
  const end = () => { outside.destroy(); inside.destroy(); };
  for (const socket of [outside, inside]) { socket.setNoDelay(true); socket.on("error", end).on("close", end); }
  outside.setKeepAlive(true, 30_000);
  outside.pipe(inside);
  inside.pipe(outside);
}

/** Connects to every address of the call at once. Returns how many opened; the device keeps the one it likes. */
export async function dial(call: Call, options: DialOptions): Promise<number> {
  const deadline = Date.now() + (options.attemptMs ?? ATTEMPT_MS);
  const own = options.ownAddress ?? assigned;
  const opened = await Promise.all(call.from.map(async from => {
    const six = isIP(from.address) === 6;
    // The device expects the connection from the very address it dials.
    if (six && (!call.to || !own(call.to))) return 0;
    const socket = await attempt(from, call.port, six ? call.to : undefined, deadline, options.signal);
    if (!socket) return 0;
    handOver(socket, options.listener);
    return 1;
  }));
  return opened.reduce<number>((sum, one) => sum + one, 0);
}
