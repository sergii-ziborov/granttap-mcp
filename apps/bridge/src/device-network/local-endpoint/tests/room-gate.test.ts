import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import type { TLSSocket } from "node:tls";
import test from "node:test";
import { admitsUpgrade, MAX_HEAD_BYTES, readRequestHead, validRoomAccess } from "../room-gate";

const access = { room: "a1".repeat(16), credential: "c3".repeat(32) };
const lines = (...parts: string[]) => `${parts.join("\r\n")}\r\n\r\n`;
const good = [`GET /ws?room=${access.room} HTTP/1.1`, "Host: 192.168.1.20:3201", "Upgrade: websocket",
  "Connection: Upgrade", `Authorization: Bearer ${access.credential}`, "Sec-WebSocket-Version: 13",
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="];
const without = (name: string) => good.filter((line) => !line.startsWith(`${name}:`));

test("only a complete upgrade to this room with its credential is admitted", () => {
  assert.equal(admitsUpgrade(lines(...good), access), true);
  assert.equal(admitsUpgrade(lines(`GET /?room=${access.room} HTTP/1.1`, ...good.slice(1)), access), true);
  assert.equal(admitsUpgrade(lines(...without("Connection"), "Connection: keep-alive, Upgrade"), access), true);
  const refused: [string, string][] = [
    ["an incomplete head", `${good.join("\r\n")}\r\n`],
    ["another method", lines(`POST /ws?room=${access.room} HTTP/1.1`, ...good.slice(1))],
    ["HTTP/1.0", lines(`GET /ws?room=${access.room} HTTP/1.0`, ...good.slice(1))],
    ["another path", lines(`GET /pair/${"0".repeat(32)}?room=${access.room} HTTP/1.1`, ...good.slice(1))],
    ["an absolute target", lines(`GET http://x/ws?room=${access.room} HTTP/1.1`, ...good.slice(1))],
    ["another room", lines(`GET /ws?room=${"b".repeat(32)} HTTP/1.1`, ...good.slice(1))],
    ["two rooms", lines(`GET /ws?room=${access.room}&room=${access.room} HTTP/1.1`, ...good.slice(1))],
    ["no upgrade", lines(...without("Upgrade"))],
    ["no connection upgrade", lines(...without("Connection"), "Connection: keep-alive")],
    ["no credential", lines(...without("Authorization"))],
    ["a wrong credential", lines(...without("Authorization"), `Authorization: Bearer ${"0".repeat(64)}`)],
    ["a prefix of the credential", lines(...without("Authorization"), `Authorization: Bearer ${access.credential.slice(2)}`)],
    ["two credentials", lines(...good, `Authorization: Bearer ${access.credential}`)],
    ["a body", lines(...good, "Content-Length: 5")],
    ["chunked", lines(...good, "Transfer-Encoding: chunked")],
    ["a folded header", lines(...good, " folded")],
    ["a bare line feed", lines(...good, "X-A: 1\nX-B: 2")],
    ["a malformed header", lines(...good, "no colon")],
  ];
  for (const [label, head] of refused) assert.equal(admitsUpgrade(head, access), false, label);
});

test("room access needs a room id and a 64-hex credential", () => {
  assert.equal(validRoomAccess(access), true);
  assert.equal(validRoomAccess({ room: access.room }), false);
  assert.equal(validRoomAccess({ room: access.room, credential: "short" }), false);
  assert.equal(validRoomAccess({ room: "not-hex", credential: access.credential }), false);
  assert.equal(validRoomAccess(null), false);
});

test("the request head is read whole with the bytes after it, and refused when too long or cut off", async () => {
  const split = new PassThrough();
  const reading = readRequestHead(split as unknown as TLSSocket);
  split.write(Buffer.from(good.slice(0, 3).join("\r\n")));
  split.write(Buffer.from(`\r\n${good.slice(3).join("\r\n")}\r\n\r\nframe`));
  const read = await reading;
  assert.equal(read?.head, lines(...good));
  assert.equal(read?.bytes.toString("latin1"), `${lines(...good)}frame`);

  const long = new PassThrough();
  const tooLong = readRequestHead(long as unknown as TLSSocket);
  long.write(Buffer.alloc(MAX_HEAD_BYTES, "a"));
  assert.equal(await tooLong, null);

  const cut = new PassThrough();
  const ended = readRequestHead(cut as unknown as TLSSocket);
  cut.end("GET / HTTP/1.1\r\n");
  assert.equal(await ended, null);
});
