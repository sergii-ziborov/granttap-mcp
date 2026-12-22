import assert from "node:assert/strict";
import { createHash, X509Certificate } from "node:crypto";
import { createServer, type Server } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as tlsConnect, type PeerCertificate } from "node:tls";
import test from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { createSelfSignedCertificate } from "../certificate";
import { ConnectionLimiter, startTlsFront } from "../tls-front";

const identity = createSelfSignedCertificate();
const access = { room: "a1".repeat(16), credential: "c3".repeat(32) };
const pin = createHash("sha256").update(new X509Certificate(identity.cert).raw).digest("hex");

/** What a phone does: trust nothing but the certificate whose SHA-256 matches the sealed record. */
function pinned(expected: string) {
  return { ca: [identity.cert], servername: "granttap.local",
    checkServerIdentity: (_host: string, peer: PeerCertificate) =>
      createHash("sha256").update(peer.raw).digest("hex") === expected ? undefined : new Error("certificate pin mismatch") };
}

async function backend(): Promise<{ server: Server; port: number; seen: string[]; dialled: () => number }> {
  const seen: string[] = [];
  let dialled = 0;
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    response.end(JSON.stringify({ ok: true, via: request.socket.remoteAddress }));
  });
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket, request) => {
    seen.push(`upgrade ${request.url} ${request.headers.authorization}`);
    socket.on("message", (data) => socket.send(`echo:${String(data)}`));
  });
  server.on("connection", () => { dialled += 1; });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as { port: number }).port, seen, dialled: () => dialled };
}

function get(port: number, expected: string, path = "/health"): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = httpsRequest({ host: "127.0.0.1", port, path, agent: false,
      headers: { Authorization: `Bearer ${access.credential}` }, ...pinned(expected) }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    request.on("error", reject);
    request.end();
  });
}

function open(port: number, path: string, headers: Record<string, string>): Promise<string> {
  const socket = new WebSocket(`wss://127.0.0.1:${port}${path}`, { headers, ...pinned(pin) });
  return new Promise<string>((resolve, reject) => {
    socket.once("open", () => socket.send("hello"));
    socket.once("message", (data) => { resolve(String(data)); socket.close(); });
    socket.once("unexpected-response", (_request, response) => reject(new Error(`refused ${response.statusCode}`)));
    socket.once("error", reject);
  });
}

test("the TLS front passes this room's authenticated upgrade to the loopback relay only for the pinned certificate", async () => {
  const relay = await backend();
  const front = await startTlsFront({ key: identity.key, cert: identity.cert, port: 0, host: "127.0.0.1",
    targetPort: relay.port, access });
  try {
    assert.ok(front.port > 0);
    assert.equal(await open(front.port, `/ws?room=${access.room}`, { Authorization: `Bearer ${access.credential}` }),
      "echo:hello");
    assert.deepEqual(relay.seen, [`upgrade /ws?room=${access.room} Bearer ${access.credential}`]);
    await assert.rejects(get(front.port, "00".repeat(32)), /pin mismatch/);
    const other = createSelfSignedCertificate();
    const impostor = await startTlsFront({ key: other.key, cert: other.cert, port: 0, host: "127.0.0.1",
      targetPort: relay.port, access });
    try {
      await assert.rejects(get(impostor.port, pin));
      assert.equal(relay.seen.length, 1);
    } finally { await impostor.close(); }
  } finally {
    await front.close();
    await new Promise<void>((resolve) => relay.server.close(() => resolve()));
  }
});

test("nothing but this room's authenticated upgrade ever reaches the relay from the network", async () => {
  const relay = await backend();
  const front = await startTlsFront({ key: identity.key, cert: identity.cert, port: 0, host: "127.0.0.1",
    targetPort: relay.port, access });
  const bearer = { Authorization: `Bearer ${access.credential}` };
  try {
    for (const path of ["/health", "/pair/" + "0".repeat(32), `/endpoint?room=${access.room}&recipient=x`,
      `/push/status?room=${access.room}`]) assert.equal(await get(front.port, pin, path), 401, path);
    await assert.rejects(open(front.port, `/ws?room=${access.room}`, { Authorization: `Bearer ${"0".repeat(64)}` }), /401/);
    await assert.rejects(open(front.port, `/ws?room=${"b".repeat(32)}`, bearer), /401/, "a room it would pin");
    await assert.rejects(open(front.port, `/ws?room=${access.room}&room=${"b".repeat(32)}`, bearer), /401/);
    await assert.rejects(open(front.port, `/other?room=${access.room}`, bearer), /401/);
    await assert.rejects(open(front.port, `/ws?room=${access.room}`, {}), /401/);
    assert.equal(relay.dialled(), 0);
    assert.deepEqual(relay.seen, []);
  } finally {
    await front.close();
    await new Promise<void>((resolve) => relay.server.close(() => resolve()));
  }
});

test("the TLS front refuses connections over its per-address rate before any handshake", async () => {
  const relay = await backend();
  const front = await startTlsFront({ key: identity.key, cert: identity.cert, port: 0, host: "127.0.0.1",
    targetPort: relay.port, access, limits: { perAddressPerMinute: 2 } });
  const attempt = () => new Promise<boolean>((resolve) => {
    const socket = tlsConnect({ host: "127.0.0.1", port: front.port, ...pinned(pin) });
    socket.once("secureConnect", () => { socket.end(); resolve(true); });
    socket.once("error", () => resolve(false));
    socket.once("close", () => resolve(false));
  });
  try {
    assert.equal(await attempt(), true);
    assert.equal(await attempt(), true);
    assert.equal(await attempt(), false);
    assert.equal(relay.seen.length, 0);
  } finally {
    await front.close();
    await new Promise<void>((resolve) => relay.server.close(() => resolve()));
  }
});

test("the TLS front reports an occupied port instead of claiming to listen", async () => {
  const relay = await backend();
  try {
    await assert.rejects(startTlsFront({ key: identity.key, cert: identity.cert, port: relay.port,
      host: "127.0.0.1", targetPort: relay.port, access }), /EADDRINUSE/);
  } finally { await new Promise<void>((resolve) => relay.server.close(() => resolve())); }
});

test("the connection limiter bounds the rate per address, the concurrent total and per address", () => {
  const limiter = new ConnectionLimiter({ perAddressPerMinute: 3, maxConcurrent: 4, maxPerAddress: 2 });
  assert.equal(limiter.admit("a", 0), true);
  assert.equal(limiter.admit("a", 1), true);
  assert.equal(limiter.admit("a", 2), false, "two open connections from one address");
  limiter.release("a");
  assert.equal(limiter.admit("a", 3), true);
  limiter.release("a"); limiter.release("a");
  assert.equal(limiter.admit("a", 4), false, "a fourth attempt inside the minute");
  assert.equal(limiter.admit("a", 60_004), true, "the window moves on");
  assert.equal(limiter.admit("b", 60_005), true);
  assert.equal(limiter.admit("c", 60_006), true);
  assert.equal(limiter.admit("d", 60_007), true);
  assert.equal(limiter.admit("e", 60_008), false, "the concurrent total");
  for (const address of ["a", "b", "c", "d"]) limiter.release(address);
  assert.equal(limiter.open, 0);
  assert.equal(limiter.admit("e", 60_009), true);
  for (let index = 0; index < 5_000; index += 1) limiter.admit(`spray-${index}`, 70_000);
  limiter.admit("late", 200_000);
  assert.ok(limiter.trackedAddresses <= 4_096);
});
