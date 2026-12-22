import { createHash, timingSafeEqual } from "node:crypto";
import type { TLSSocket } from "node:tls";

/** The one room this computer serves and the credential every phone in it presents (the pairing's `pushAuth`). */
export type RoomAccess = { room: string; credential: string };

/** A WebSocket upgrade request head is a few hundred bytes; anything longer is refused unread. */
export const MAX_HEAD_BYTES = 8_192;
const HEAD_DEADLINE_MS = 10_000;
const HEADER_LINE = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*(.*?)[ \t]*$/;
const SINGLE = new Set(["authorization", "connection", "host", "upgrade"]);
const ROOM = /^[a-f0-9]{16,64}$/;
const CREDENTIAL = /^[a-f0-9]{64}$/;

export function validRoomAccess(access: Partial<RoomAccess> | null | undefined): access is RoomAccess {
  return typeof access?.room === "string" && ROOM.test(access.room)
    && typeof access.credential === "string" && CREDENTIAL.test(access.credential);
}

const digest = (value: string) => createHash("sha256").update(value).digest();

function sameCredential(presented: string, expected: string): boolean {
  // Equal-length digests keep the comparison constant time whatever was presented.
  return timingSafeEqual(digest(presented), digest(expected)) && CREDENTIAL.test(presented);
}

function headerTable(lines: string[]): Map<string, string> | null {
  const headers = new Map<string, string>();
  for (const line of lines) {
    // No folded, bare-CR/LF or control-character lines: the relay must parse exactly what was checked here.
    if (/[\0-\x08\x0a-\x1f\x7f]/.test(line)) return null;
    const match = HEADER_LINE.exec(line);
    if (!match) return null;
    const name = match[1]!.toLowerCase();
    if (name === "content-length" || name === "transfer-encoding") return null;
    if (SINGLE.has(name) && headers.has(name)) return null;
    headers.set(name, headers.has(name) ? `${headers.get(name)}, ${match[2]}` : match[2]!);
  }
  return headers;
}

/**
 * Whether one complete request head (through the blank line) is a room-authenticated WebSocket upgrade for this
 * computer's room: `GET /` or `/ws`, exactly that room, the room's credential, and nothing the relay could read
 * as a second request. Everything else on the relay (pairing mailboxes, the directory, push registration, and
 * rooms it would pin on first use) stays unreachable from the network.
 */
export function admitsUpgrade(head: string, access: RoomAccess): boolean {
  if (!head.endsWith("\r\n\r\n")) return false;
  const [requestLine, ...lines] = head.slice(0, -4).split("\r\n");
  const target = /^GET (\/\S*) HTTP\/1\.1$/.exec(requestLine ?? "")?.[1];
  if (!target || target.includes("#")) return false;
  let url: URL;
  try { url = new URL(target, "http://relay.invalid"); } catch { return false; }
  if (url.pathname !== "/" && url.pathname !== "/ws") return false;
  const rooms = url.searchParams.getAll("room");
  if (rooms.length !== 1 || rooms[0] !== access.room) return false;
  const headers = headerTable(lines);
  if (!headers) return false;
  if (headers.get("upgrade")?.toLowerCase() !== "websocket") return false;
  if (!(headers.get("connection") ?? "").toLowerCase().split(",").some((token) => token.trim() === "upgrade")) return false;
  const bearer = /^Bearer (\S+)$/.exec(headers.get("authorization") ?? "")?.[1];
  return bearer !== undefined && sameCredential(bearer, access.credential);
}

/**
 * Reads the first request head from a decrypted client and settles with every byte read so far once it is
 * complete, or with null when the client sends too much, closes, or stalls past the deadline.
 */
export function readRequestHead(client: TLSSocket): Promise<{ head: string; bytes: Buffer } | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (value: { head: string; bytes: Buffer } | null) => {
      clearTimeout(timer);
      client.off("data", onData).off("end", onEnd).off("close", onEnd);
      client.pause();
      resolve(value);
    };
    const onEnd = () => finish(null);
    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      const bytes = Buffer.concat(chunks);
      const end = bytes.indexOf("\r\n\r\n");
      if (end >= 0 && end + 4 <= MAX_HEAD_BYTES) finish({ head: bytes.subarray(0, end + 4).toString("latin1"), bytes });
      else if (size >= MAX_HEAD_BYTES) finish(null);
    };
    const timer = setTimeout(onEnd, HEAD_DEADLINE_MS);
    timer.unref();
    client.on("data", onData).once("end", onEnd).once("close", onEnd);
  });
}
