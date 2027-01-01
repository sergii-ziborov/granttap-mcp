import { connect } from "node:net";
import { outsideAddress } from "./call";

const FRESH_MS = 5 * 60_000;

/** Asks the directory which address and port a connection from `localPort` has on the Internet. */
export function seenFrom(host: string, localPort: number, port = 80): Promise<{ address: string; port: number } | null> {
  return new Promise(resolve => {
    const socket = connect({ host, port, family: 4, localPort });
    let text = "";
    const finish = () => {
      socket.destroy();
      const match = /\r\n\r\n(\d{1,3}(?:\.\d{1,3}){3}) (\d{1,5})\s*$/.exec(text);
      resolve(match ? { address: match[1]!, port: Number(match[2]) } : null);
    };
    socket.setTimeout(5_000, finish);
    socket.once("connect", () => socket.write(`GET /seen HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`));
    socket.on("data", chunk => { text += chunk.toString("latin1"); if (text.length > 4_096) finish(); });
    socket.once("error", finish).once("end", finish);
  });
}

/**
 * This computer's IPv4 address on the Internet, when its router keeps port numbers, which is what lets a device
 * name the port in advance. Null behind a router that changes them. Asked at most every five minutes, or at once
 * when this computer's own addresses change.
 */
export function outsideIPv4(host: string, ask = seenFrom, now = Date.now) {
  let known: { at: number; network: string; address: string | null } | undefined;
  return async (network: string): Promise<string | null> => {
    if (known && known.network === network && now() - known.at < FRESH_MS) return known.address;
    const localPort = 20_000 + Math.floor(Math.random() * 40_000);
    const seen = await ask(host, localPort);
    const address = seen && seen.port === localPort && outsideAddress(seen.address) ? seen.address : null;
    known = { at: now(), network, address };
    return address;
  };
}
