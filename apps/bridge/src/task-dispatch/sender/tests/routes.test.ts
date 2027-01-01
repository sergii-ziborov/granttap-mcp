import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test, { type TestContext } from 'node:test';
import { generateKeyPair } from '../../../../../../packages/core/crypto';
import type { PeerConfig } from '../../../../../../packages/core/relay-client';
import { digest } from '../../journal';
import { NativeTaskQueueSender } from '../index';

const scope = { sessionId: 'chat', provider: 'codex' as const };
const origin = 'wss://original.example', direct = 'ws://127.0.0.1:3202';
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'granttap-queue-affinity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const keys = generateKeyPair(), now = Date.now();
  const machine: PeerConfig = { role: 'machine', myPublicKey: keys.publicKey, mySecretKey: keys.secretKey,
    peerPublicKey: generateKeyPair().publicKey, room: 'ab'.repeat(16), pushAuth: 'cd'.repeat(32),
    relayUrl: origin, senderId: 'fixture', deviceName: 'fixture' };
  const calls: string[] = [];
  const sender = (relayUrl: string, fail = false) => new NativeTaskQueueSender({
    root, config: { ...machine, relayUrl }, pairingRelayUrl: origin,
    request: async (input, init) => {
      const url = new URL(String(input));
      calls.push(init!.method + ' ' + url.origin);
      if (fail) return new Response(null, { status: 503 });
      return Response.json({ job: { id: url.pathname.split('/').at(-1), state: 'queued',
        notBefore: now, expiresAt: now + 60_000 } });
    },
  });
  const put = (s: NativeTaskQueueSender, id: string) => s.submit(scope,
    { type: 'user.message', sessionId: 'chat', agent: 'codex', text: 'Fixture', createdAt: now, messageId: id }, now, now);
  const legacy = (id: string) => rmSync(join(root, digest(machine.room), id, 'route.json'), { force: true });
  const full = (id: string) => truncateSync(join(root, digest(machine.room), id, 'body.json'), 48_000_000);
  return { calls, sender, put, legacy, full };
}

test('unconfirmed native submissions never replay on another endpoint or block work belonging there', async t => {
  const { sender, put, calls } = fixture(t);
  await assert.rejects(put(sender(direct, true), 'local-id-001'));
  await assert.rejects(put(sender(origin, true), 'saved-id-002'));
  calls.length = 0;
  await sender(origin).retryPending();
  assert.deepEqual(calls, ['PUT https://original.example']);
  await sender(direct).retryPending();
  assert.deepEqual(calls, ['PUT https://original.example', 'PUT http://127.0.0.1:3202']);
  await assert.rejects(sender(origin).status(scope, 'local-id-001'));
  assert.equal(calls.length, 2);
});

test('legacy desktop and transfer records stay on the original pairing after switching to directLocal', async t => {
  const { sender, put, calls, legacy } = fixture(t);
  for (const id of ['00000000-0000-4000-8000-000000000111', 'peer-first-operation']) {
    await put(sender(origin), id);
    legacy(id);
    calls.length = 0;
    await assert.rejects(sender(direct).status(scope, id));
    await assert.rejects(sender(direct).cancel(scope, id));
    assert.deepEqual(calls, []);
    assert.equal((await sender(origin).status(scope, id)).state, 'queued');
  }
});

test('legacy monitor continuations already using directLocal stay local, also after the next restart', async t => {
  const { sender, put, calls, legacy } = fixture(t);
  for (const id of ['limit-continue-fixture', 'background-continue-fixture']) {
    await put(sender(direct), id);
    legacy(id);
    calls.length = 0;
    assert.equal((await sender(direct).status(scope, id)).state, 'queued');
    await assert.rejects(sender(origin).status(scope, id));
    assert.deepEqual(calls, ['GET http://127.0.0.1:3202']);
  }
});

test('unconfirmed payloads still count against the room capacity after changing routes', async t => {
  const { sender, put, calls, full } = fixture(t);
  await assert.rejects(put(sender(direct, true), 'local-capacity'));
  full('local-capacity');
  calls.length = 0;
  await assert.rejects(put(sender(origin), 'other-capacity'), /capacity reached/);
  assert.deepEqual(calls, []);
});
