import assert from "node:assert/strict";
import { createServer, type AddressInfo, type Socket } from "node:net";
import test from "node:test";
import { generateKeyPair, seal } from "../../../../../../packages/core/crypto";
import type { PeerConfig } from "../../../../../../packages/core/relay-client";
import { callRecipient, openCall, outsideAddress, type Call } from "../call";
import { dial } from "../dial";
import { outsideIPv4, seenFrom } from "../outside";
import { listenForCalls } from "../index";

const phone = generateKeyPair(), stranger = generateKeyPair(), machine = generateKeyPair();
const room = "a1".repeat(16), credential = "c3".repeat(32);
const config = { relayUrl: "ws://127.0.0.1:3202", directoryUrl: "wss://directory.example", room, role: "machine",
  pushAuth: credential, myPublicKey: machine.publicKey, mySecretKey: machine.secretKey,
  peerPublicKey: phone.publicKey } as PeerConfig;
const from = [{ address: "93.184.216.34", port: 51_000 }, { address: "2a02:8084::9", port: 51_000 }];

function sealed(over: Record<string, unknown> = {}, keys = phone) {
  const expiresAt = Date.now() + 30_000;
  const payload = { schema: "granttap.call.v1", room, expiresAt, from, port: 42_000, to: "2a02:8084::1", ...over };
  return { recipient: callRecipient(keys.publicKey, machine.publicKey), expiresAt,
    ...seal(payload, machine.publicKey, keys.secretKey) };
}
const listening = (server: ReturnType<typeof createServer>, port = 0) => new Promise<number>(resolve =>
  server.listen(port, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

test("a call names only Internet addresses, fresh, for this pairing and from an approved device", () => {
  const read = (value: ReturnType<typeof sealed>) => openCall(value, config, [phone.publicKey]);
  assert.deepEqual(read(sealed()), { from, port: 42_000, to: "2a02:8084::1" });
  assert.equal(read(sealed({}, stranger)), null);
  assert.equal(read(sealed({ room: "b2".repeat(16) })), null);
  assert.equal(read(sealed({ port: 22 })), null);
  assert.equal(read({ ...sealed(), expiresAt: Date.now() + 60_000 }), null);
  assert.equal(openCall(sealed(), config, [phone.publicKey], Date.now() + 31_000), null);
  assert.deepEqual(read(sealed({ from: [{ address: "192.168.1.1", port: 51_000 }, from[0]] }))?.from, [from[0]]);
  for (const inside of ["127.0.0.1", "10.0.0.1", "100.64.1.1", "169.254.1.1", "172.16.0.1", "224.0.0.1", "::1", "fe80::1",
    "fd00::1", "2001:db8::1", "::ffff:10.0.0.1", "host.example", 7]) assert.equal(outsideAddress(inside), false, String(inside));
});

test("this computer connects from the named port and hands the connection to its own listener", async () => {
  const listener = createServer(socket => socket.on("data", data => socket.end(`served ${data}`)));
  const ports: (number | undefined)[] = [];
  let reply = "";
  const device = createServer((socket: Socket) => { ports.push(socket.remotePort); socket.write("hello");
    socket.on("data", data => { reply += data; }); });
  const target = await listening(listener), address = { address: "127.0.0.1", port: await listening(device) };
  const port = 42_000 + Math.floor(Math.random() * 10_000);
  assert.equal(await dial({ from: [address], port }, { listener: target, attemptMs: 2_000 }), 1);
  for (let n = 0; n < 50 && !reply; n++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(ports, [port]);
  assert.equal(reply, "served hello");
  listener.close();
  device.close();
});

test("it keeps trying until the device is there, and gives up in time", async () => {
  const device = createServer(socket => socket.end());
  const port = await listening(device);
  await new Promise(resolve => device.close(resolve));
  const call: Call = { from: [{ address: "127.0.0.1", port }], port: 43_000 + Math.floor(Math.random() * 10_000) };
  assert.equal(await dial(call, { listener: 1, attemptMs: 300 }), 0);
  const later = createServer(socket => socket.end());
  setTimeout(() => later.listen(port, "127.0.0.1"), 300);
  assert.equal(await dial({ ...call, port: call.port + 1 }, { listener: 1, attemptMs: 3_000 }), 1);
  later.close();
  assert.equal(await dial({ ...call, from: [{ address: "2a02:8084::9", port }], to: "2a02:8084::1" },
    { listener: 1, attemptMs: 300, ownAddress: () => false }), 0, "an address of another computer is not used");
});

test("the outside address is offered only when the router keeps port numbers, and is asked rarely", async () => {
  const server = createServer(socket => socket.once("data", () =>
    socket.end(`HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\n93.184.216.34 ${socket.remotePort}\n`)));
  const port = await listening(server);
  const local = 30_000 + Math.floor(Math.random() * 10_000);
  assert.deepEqual(await seenFrom("127.0.0.1", local, port), { address: "93.184.216.34", port: local });
  server.close();
  let asked = 0, clock = 0, shift = 0;
  const ask = outsideIPv4("directory.example", async (_host, own) => { asked += 1;
    return { address: "93.184.216.34", port: own + shift }; }, () => clock);
  assert.equal(await ask("home"), "93.184.216.34");
  assert.equal(await ask("home"), "93.184.216.34");
  assert.equal(asked, 1);
  shift = 1;
  assert.equal(await ask("cafe"), null, "a changed port cannot be named in advance");
  clock = 5 * 60_000;
  shift = 0;
  assert.equal(await ask("cafe"), "93.184.216.34");
});

test("the line is authenticated, answers real calls only, and is opened again after it ends or falls silent", async () => {
  const answered: Call[] = [], failures: number[] = [], asked: string[] = [];
  let round = 0;
  const fetcher = (async (input: URL, init: RequestInit) => {
    asked.push(`${input} ${new Headers(init.headers).get("authorization")}`);
    round += 1;
    if (round === 1) return new Response("no", { status: 404 });
    const text = new TextEncoder();
    return new Response(new ReadableStream({ start(stream) {
      if (round === 2) {
        const line = JSON.stringify(sealed());
        stream.enqueue(text.encode(`\n${JSON.stringify(sealed({}, stranger))}\nnot json\n${line.slice(0, 40)}`));
        stream.enqueue(text.encode(`${line.slice(40)}\n`));
        stream.close();
      } else init.signal!.addEventListener("abort", () => stream.error(new Error("aborted")));
    } }));
  }) as typeof fetch;
  const stop = listenForCalls(config, { listener: 1, log: () => {}, fetcher, silenceMs: 40,
    answer: async call => { answered.push(call); return 1; }, wait: count => { failures.push(count); return 1; } });
  for (let n = 0; n < 100 && round < 4; n++) await new Promise(resolve => setTimeout(resolve, 10));
  stop();
  assert.equal(asked[0], `https://directory.example/endpoint/calls?room=${room} Bearer ${credential}`);
  assert.equal(answered.length, 1);
  assert.deepEqual(answered[0]!.from, from);
  assert.deepEqual(failures.slice(0, 3), [1, 0, 1]);
});
