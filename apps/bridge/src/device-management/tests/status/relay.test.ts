import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { WebSocketServer, type WebSocket } from 'ws';
import { publicKeyIdentifier } from '../../../../../../packages/core/ciphertext-recipient';
import { generateKeyPair, open } from '../../../../../../packages/core/crypto';
import { RelayClient } from '../../../../../../packages/core/relay-client';
import { sealEnvelope } from '../../../../../../packages/core/relay-envelope';
import { DeviceManagementResult, Envelope } from '../../../../../../packages/protocol/schema';

function isolatedComputer(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'granttap-status-relay-'));
  const previous = process.env;
  const absent = join(home, 'not-installed');
  process.env = { HOME: home, PATH: home, GRANTTAP_CONFIG_DIR: home, GRANTTAP_COMPUTER_ID: 'fixture-computer',
    GRANTTAP_CLAUDE_BIN: absent, GRANTTAP_CODEX_BIN: absent, GRANTTAP_GROK_BIN: absent,
    GRANTTAP_CURSOR_AGENT_BIN: absent, GRANTTAP_ANTIGRAVITY_BIN: absent, GRANTTAP_KIMI_BIN: absent };
  let release!: () => void, started!: () => void;
  const checking = new Promise<void>(resolve => { started = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(globalThis, 'fetch', async () => {
    started();
    await blocked;
    throw Error('Registry offline');
  });
  t.after(() => { release(); process.env = previous; rmSync(home, { recursive: true, force: true }); });
  return { home, checking, release };
}

async function loopback(t: TestContext, home: string) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const relayUrl = `ws://127.0.0.1:${address.port}`, room = 'status-room';
  const machine = generateKeyPair(), owner = generateKeyPair(), asking = generateKeyPair();
  const config = { relayUrl, room, role: 'machine' as const, deviceName: 'Fixture', senderId: 'machine',
    myPublicKey: machine.publicKey, mySecretKey: machine.secretKey,
    peerPublicKey: owner.publicKey, extraPeerPublicKeys: [asking.publicKey] };
  writeFileSync(join(home, 'machine.json'), JSON.stringify(config), { mode: 0o600 });
  const client = new RelayClient(config, { autoReconnect: false });
  t.after(async () => {
    for (const socket of server.clients) socket.close(1000);
    client.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const { handleDeviceManagement } = await import('../../index');
  client.onMessage((payload, peer) => payload.type === 'device.manage'
    ? handleDeviceManagement(client, payload, peer) : false);
  const connection = once(server, 'connection');
  await client.connect();
  const [socket] = await connection as [WebSocket];
  const frames = on(socket, 'message', { signal: t.signal });
  const next = async () => {
    for (;;) {
      const frame = JSON.parse((await frames.next()).value[0].toString());
      if (frame.to !== 'all') return frame; // Ignore the initial hello to each peer.
    }
  };
  socket.send(JSON.stringify({ type: 'relay.capabilities', recipientRouting: true }));
  const phone = { relayUrl, room, role: 'phone' as const, deviceName: 'Fixture', senderId: 'phone',
    myPublicKey: asking.publicKey, mySecretKey: asking.secretKey, peerPublicKey: machine.publicKey };
  return { socket, phone, owner, next };
}

test('the relay gets a recoverable status for the requesting phone before the request ACK',
  { timeout: 15_000 }, async t => {
    const { home, checking, release } = isolatedComputer(t);
    const { socket, phone, owner, next } = await loopback(t, home);
    const start = Date.now();
    socket.send(sealEnvelope(phone, { type: 'device.manage', action: 'status', requestId: 'refresh', createdAt: start },
      'machine', { deliveryId: 'status-request', ttlMs: 60_000 }));
    const first = await next();
    const ack = await next();
    await checking;
    release();
    const last = await next();
    assert.deepEqual(ack, { type: 'relay.ack', deliveryId: 'status-request' });
    for (const [raw, phase] of [[first, 'running'], [last, 'completed']] as const) {
      const frame = Envelope.parse(raw);
      assert.equal(frame.to, 'phone');
      assert.equal(frame.recipientKeyId, publicKeyIdentifier(phone.myPublicKey));
      assert.ok(frame.deliveryId, 'a dropped socket must not lose a status reply');
      assert.ok(frame.expiresAt && frame.expiresAt >= start + 60_000 && frame.expiresAt <= Date.now() + 60_000);
      assert.equal(open(frame.nonce, frame.box, phone.peerPublicKey, owner.secretKey), null);
      const answer = DeviceManagementResult.parse(open(frame.nonce, frame.box, phone.peerPublicKey, phone.mySecretKey));
      assert.equal(answer.requestId, 'refresh');
      assert.equal(answer.phase, phase);
      assert.ok(answer.snapshot?.runtimeVersion);
    }
    assert.notEqual(first.deliveryId, last.deliveryId);
  });
