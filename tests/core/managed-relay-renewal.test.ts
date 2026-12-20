import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { generateKeyPair } from "../../packages/core/crypto";
import { RelayClient } from "../../packages/core/relay-client";
import { ManagedRelayLease } from "../../packages/core/socket-lifecycle";

test("a temporary admission outage leaves time to retry before a five-minute lease expires", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  let expiresAt = Date.now() + 300_000;
  let attempts = 0;
  const frames: unknown[] = [];
  const socket = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN,
    send(frame: string, done: () => void) { frames.push(JSON.parse(frame)); done(); },
  }) as unknown as WebSocket;
  const lease = new ManagedRelayLease();
  t.after(() => lease.stop());
  lease.start(socket, {
    connectionLeaseExpiresAt: () => expiresAt,
    upgradeHeaders: async () => {
      attempts++;
      if (attempts === 1) throw new Error("Account service temporarily unavailable");
      expiresAt = Date.now() + 300_000;
      return { "X-GrantTap-Admission": "fixture-renewal" };
    },
  });

  t.mock.timers.tick(240_000);
  await Promise.resolve();
  assert.equal(attempts, 1);
  assert.deepEqual(frames, []);
  t.mock.timers.tick(10_000);
  await Promise.resolve();
  assert.deepEqual(frames, [{ type: "relay.admission", ticket: "fixture-renewal" }]);
});

test("a long-lived computer renews managed admission without dropping its socket or chat keys", { timeout: 2_000 }, async t => {
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const own = generateKeyPair(), peer = generateKeyPair();
  let calls = 0, deadline = 0, connections = 0;
  const renewals: string[] = [];
  let renewed!: () => void;
  const renewal = new Promise<void>(resolve => { renewed = resolve; });
  sockets.on("connection", socket => {
    connections += 1;
    socket.on("message", raw => {
      const value = JSON.parse(raw.toString());
      if (value.type === "relay.admission") { renewals.push(value.ticket); renewed(); }
    });
  });
  const client = new RelayClient({ relayUrl: `ws://127.0.0.1:${(server.address() as { port: number }).port}`,
    room: "fixture-room", role: "machine", deviceName: "fixture", senderId: "fixture",
    myPublicKey: own.publicKey, mySecretKey: own.secretKey, peerPublicKey: peer.publicKey }, {
    upgradeHeaders: async () => { calls += 1; deadline = Date.now() + 200;
      return { "X-GrantTap-Admission": `fixture-ticket-${calls}` }; },
    connectionLeaseExpiresAt: () => deadline,
  });
  t.after(async () => { client.close(); for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>(resolve => sockets.close(() => server.close(() => resolve()))); });
  client.setSessionKey("task", "retained-fixture-key");
  await client.connect();
  await Promise.race([renewal, new Promise((_, reject) => setTimeout(() => reject(Error("No admission renewal")), 800))]);
  assert.deepEqual(renewals, ["fixture-ticket-2"]);
  assert.equal(connections, 1);
  assert.equal(client.isConnected, true);
  assert.equal(client.hasSessionKey("task"), true);
  client.close();
  const stoppedCalls = calls;
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(calls, stoppedCalls, "Closing a client must cancel authorization renewal");
});

test("an admission refused before any socket opens reaches the link watch and the log once", async t => {
  const own = generateKeyPair(), peer = generateKeyPair();
  const log: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: unknown) => { log.push(String(chunk)); return true; });
  const client = new RelayClient({ relayUrl: "ws://127.0.0.1:9", room: "fixture-room", role: "machine",
    deviceName: "fixture", senderId: "fixture", myPublicKey: own.publicKey, mySecretKey: own.secretKey,
    peerPublicKey: peer.publicKey }, { upgradeHeaders: async () => { throw new Error("This computer is signed out."); } });
  t.after(() => client.close());
  const stuck: string[] = [];
  client.onLinkStuck(report => { stuck.push(`${report.failures} ${report.reason}`); });
  for (let attempt = 0; attempt < 7; attempt++) await assert.rejects(client.connect(), /signed out/);
  assert.deepEqual(log, ["[relay] admission refused: This computer is signed out.\n"]);
  assert.deepEqual(stuck, ["6 admission: This computer is signed out."]);
});
