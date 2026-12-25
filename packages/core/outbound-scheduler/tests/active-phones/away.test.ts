import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import type { Payload } from '../../../../protocol/schema';
import { sendSessionPayload } from '../../../../../apps/bridge/src/host/session-keys';
import { generateKeyPair } from '../../../crypto';
import { RelayClient } from '../../../relay-client';
import { heldForAbsence } from '../..';

const payload = (type: string) => ({ type }) as unknown as Payload;
const away = () => true;

test('without a phone only replaceable reports are held back', () => {
  for (const type of ['sessions.status', 'mesh.snapshot', 'session.activity', 'machine.load', 'approvals.status']) {
    assert.equal(heldForAbsence(payload(type), { reliable: false }, away), true, type);
    assert.equal(heldForAbsence(payload(type), { reliable: false }, () => false), false, `${type} with a phone there`);
  }
  for (const type of ['approval.request', 'agent.event', 'delivery.receipt', 'delivery.arrival', 'signin.request']) {
    assert.equal(heldForAbsence(payload(type), { ttlMs: 60_000 }, away), false, `${type} waits for the phone on the relay`);
  }
  assert.equal(heldForAbsence(payload('machine.heartbeat'), { reliable: false }, away), false, 'the look itself');
  assert.equal(heldForAbsence(payload('chats.read.result'), { reliable: false, peerPublicKey: 'phone' }, away), false,
    'an answer to the phone that asked');
  assert.equal(heldForAbsence(payload('machine.load'), { reliable: false }), false, 'a process that watches no phones');
});

test('on the wire a quiet computer sends no report, still sends what matters, and resumes on the same connection', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'granttap-away-')), prior = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = directory;
  const server = new WebSocketServer({ port: 0 }); await once(server, 'listening');
  let frames = 0, connections = 0;
  server.on('connection', socket => { connections += 1; socket.on('message', () => { frames += 1; }); });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const machine = generateKeyPair(), phone = generateKeyPair();
  const client = new RelayClient({ relayUrl: `ws://127.0.0.1:${address.port}`, room: 'fixture', role: 'machine',
    deviceName: 'Fixture', senderId: 'fixture', myPublicKey: machine.publicKey, mySecretKey: machine.secretKey,
    peerPublicKey: phone.publicKey });
  t.after(async () => {
    client.close(); for (const socket of server.clients) socket.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = prior;
    rmSync(directory, { recursive: true, force: true });
  });
  const settle = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5));
  };
  await client.connect();
  await settle(() => frames >= 1);
  let gone = true;
  client.replaceablePaused = () => gone;
  const before = frames;
  const list: Payload = { type: 'sessions.status', machine: 'Fixture', sessions: [], generatedAt: 1 };
  const head: Payload = { type: 'session.activity', sessionId: 'chat-0001', agent: 'codex', state: 'idle', entries: [],
    generatedAt: 1 };
  for (let i = 0; i < 20; i++) {
    await client.send(list, 'phone', { reliable: false });
    await sendSessionPayload(client, head, 'chat-0001', 'phone', { reliable: false });
  }
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(frames, before, 'neither a report nor a key for one');
  await client.send({ type: 'machine.heartbeat', machine: 'Fixture', createdAt: 1 }, 'phone', { reliable: false });
  await settle(() => frames > before);
  assert.equal(frames, before + 1, 'the look for a phone');
  gone = false;
  await client.send(list, 'phone', { reliable: false });
  await settle(() => frames > before + 1);
  assert.equal(frames, before + 2);
  assert.equal(connections, 1, 'the same socket all along');
});
