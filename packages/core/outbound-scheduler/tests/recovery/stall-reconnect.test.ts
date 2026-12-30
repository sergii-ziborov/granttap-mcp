import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { generateKeyPair, open } from '../../../crypto';
import { RelayClient } from '../../../relay-client';
import type { Payload } from '../../../../protocol/schema';
import { loopbackRelay, ownersPairing, settle } from '../active-phones/support';

test('a relay that still answers pings but stops granting ingress credit gets a fresh socket',
  { timeout: 10_000 }, async t => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const machine = generateKeyPair(), phone = generateKeyPair();
    const client = new RelayClient({
      role: 'machine', room: 'fixture-room', senderId: 'computer', deviceName: 'Test Mac',
      relayUrl: `ws://127.0.0.1:${address.port}`, myPublicKey: machine.publicKey,
      mySecretKey: machine.secretKey, peerPublicKey: phone.publicKey,
    }, {
      autoReconnect: true, minReconnectMs: 10, maxReconnectMs: 10,
      pingIntervalMs: 20, pongTimeoutMs: 15_000, outboundStallMs: 180,
    });
    t.after(async () => {
      client.close();
      for (const socket of server.clients) socket.close(1000);
      await new Promise<void>(resolve => server.close(() => resolve()));
    });

    const received: string[][] = [];
    let pingsAtCapacity = 0;
    server.on('connection', socket => {
      const frames: string[] = [];
      received.push(frames);
      socket.send(JSON.stringify({ type: 'relay.capabilities', recipientRouting: true, ingressWindow: 16 }));
      // ws automatically replies with a pong, independently of our deliberately missing read receipts.
      socket.on('ping', () => { if (frames.length === 16) pingsAtCapacity++; });
      socket.on('message', raw => {
        const envelope = JSON.parse(raw.toString());
        const payload = open(envelope.nonce, envelope.box, machine.publicKey, phone.secretKey) as Payload | null;
        if (payload?.type === 'hello') frames.push('hello');
        if (payload?.type === 'machine.heartbeat' && envelope.to === 'phone') frames.push(payload.machine);
      });
    });
    const heartbeat = (name: string) => client.send({
      type: 'machine.heartbeat', machine: name, createdAt: Date.now(),
    }, 'phone', { reliable: false });

    await client.connect();
    await settle(() => received[0]?.length === 1);
    assert.deepEqual(received[0], ['hello']);
    // The initial hello takes the first slot. Only fifteen more writes can leave this connection.
    const pending = Promise.allSettled(Array.from({ length: 18 }, () => heartbeat('old')));
    await settle(() => received[1]?.length === 1, 3_000);
    assert.equal(received[0]?.length, 16);
    assert.ok(pingsAtCapacity > 0, 'the first socket was still returning pongs at capacity');
    assert.equal(received.length, 2, 'waiting work must reconnect without waiting for a missing pong');
    const results = await pending;
    assert.equal(results.filter(result => result.status === 'rejected').length, 3);
    assert.ok(client.isConnected);
    await heartbeat('new');
    await settle(() => received[1]!.length >= 2);
    assert.deepEqual(received[1], ['hello', 'new'], 'a fresh queue never resends the failed generation');
  });

test('local recovery keeps the phone paired and restores encrypted traffic in both directions', async t => {
  const pairing = ownersPairing(Date.now());
  const server = await loopbackRelay(pairing.keys);
  const machine = new RelayClient({ ...pairing.config(server.url), extraPeerPublicKeys: [] },
    { autoReconnect: true, minReconnectMs: 10, maxReconnectMs: 10 });
  const phone = new RelayClient(pairing.phoneConfig(0, server.url));
  t.after(async () => { machine.close(); phone.close(); await server.close(); });
  let opens = 0, answers = 0, requests = 0;
  machine.onConnected(() => { opens++; });
  machine.onMessage(async (request, peerPublicKey) => {
    if (request.type !== 'computer.check') return false;
    requests++;
    await machine.send({ type: 'machine.heartbeat', machine: 'Recovered', createdAt: Date.now() },
      'phone', { reliable: false, peerPublicKey });
    return true;
  });
  phone.onMessage(message => {
    if (message.type === 'machine.heartbeat' && message.machine === 'Recovered') answers++;
  });
  await phone.connect();
  await machine.connect();
  await settle(() => server.uploads.length === 1);
  phone.refreshConnection();
  assert.ok(phone.isConnected, 'one-shot clients never cycle their own link');
  machine.refreshConnection();
  await settle(() => opens === 2 && server.uploads.length === 2);
  assert.equal(opens, 2);
  await phone.send({ type: 'computer.check', requestId: '00000000-0000-4000-8000-000000000001', createdAt: Date.now() }, 'machine');
  await settle(() => answers === 1);
  assert.equal(requests, 1);
  assert.equal(answers, 1);
});
