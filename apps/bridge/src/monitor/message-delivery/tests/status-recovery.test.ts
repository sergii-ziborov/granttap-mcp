import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { generateKeyPair } from '../../../../../../packages/core/crypto';
import { beginDelivery, completeDelivery, rejectCompletedDelivery, acknowledgeProcessingDelivery } from '../../../delivery';
import { TaskDispatchInbox } from '../../../task-dispatch';
import { handleMonitorMessage } from '../../handlers/inbound';

test('status refresh recovers original receipts across restart without another provider turn', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-status-'));
  const prior = process.env.GRANTTAP_CONFIG_DIR; process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(() => { if (prior == null) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = prior; rmSync(root, { recursive: true, force: true }); });
  const scope = { room: 'room', peerPublicKey: 'origin', sessionId: 'grok-chat' }, now = Date.now();
  beginDelivery('failed-message', now, scope); completeDelivery('failed-message', now);
  rejectCompletedDelivery('failed-message', 'Grok did not accept the message', now);
  beginDelivery('processing-message', now, scope); acknowledgeProcessingDelivery('processing-message', now);
  beginDelivery('unvalidated-message', now, scope);
  assert.equal(beginDelivery('failed-message', now, { ...scope, peerPublicKey: 'other' }), 'foreign');
  const sent: any[] = [];
  const client = { room: 'room', send: async (payload: unknown, _to: unknown, options: unknown) =>
    { sent.push({ payload, options }); } };
  const query = async (messageId: string, peerPublicKey = 'origin', sessionId = 'grok-chat') => {
    sent.length = 0;
    await handleMonitorMessage(client as never, { type: 'delivery.receipt.query', messageId, sessionId,
      createdAt: Date.now() } as never, { leadership: { acquire: () => true }, subscriptions: new Set(),
      publish: async () => { throw new Error('No discovery or provider work is needed for a receipt.'); }, peerPublicKey });
    return sent;
  };
  await query('failed-message');
  assert.equal(sent[0]?.payload.status, 'rejected');
  assert.equal(sent[0]?.payload.error, 'Grok did not accept the message');
  assert.equal(sent[0]?.options.peerPublicKey, 'origin');
  await query('processing-message'); assert.equal(sent[0]?.payload.status, 'accepted');
  for (const args of [['failed-message', 'other'], ['failed-message', 'origin', 'other-chat'],
    ['missing'], ['unvalidated-message']]) { await query(...args as [string, string?, string?]); assert.equal(sent.length, 0); }
  client.room = 'other-room'; await query('failed-message'); assert.equal(sent.length, 0);
});

test('confirmed provider activity survives receipt replay without becoming a response', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-started-status-'));
  const prior = process.env.GRANTTAP_CONFIG_DIR; process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(() => { if (prior == null) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = prior; rmSync(root, { recursive: true, force: true }); });
  const scope = { room: 'room', peerPublicKey: 'origin', sessionId: 'grok-chat' }, now = Date.now();
  beginDelivery('active-message', now - 10, scope); acknowledgeProcessingDelivery('active-message', now - 5);
  completeDelivery('active-message', now - 2);
  const delivery = await import('../../../delivery');
  delivery.acknowledgeAgentActivity('active-message', now - 1);
  const sent: any[] = [];
  const client = { room: 'room', send: async (payload: unknown) => { sent.push(payload); } };
  await handleMonitorMessage(client as never, { type: 'delivery.receipt.query', messageId: 'active-message',
    sessionId: scope.sessionId, createdAt: now } as never,
  { leadership: { acquire: () => true }, subscriptions: new Set(), publish: async () => {}, peerPublicKey: 'origin' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].status, 'accepted');
  assert.equal(sent[0].agentActivityAt, now - 1);
  rejectCompletedDelivery('active-message', 'Provider stopped', now);
  assert.equal(delivery.deliveryReceiptStatus('active-message', scope)?.status, 'rejected');
});

test('status refresh recovers Mac arrival while an original task has no native session', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-queued-status-'));
  const prior = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(() => {
    if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = prior;
    rmSync(root, { recursive: true, force: true });
  });
  const phone = generateKeyPair().publicKey;
  const room = 'queue-status-room';
  const id = 'queued-followup-id';
  const now = Date.now();
  const inbox = new TaskDispatchInbox(join(root, 'task-dispatch'), room);
  inbox.stage({ type: 'task.dispatch', jobId: id, token: 'a'.repeat(64),
    createdAt: now, notBefore: now, expiresAt: now + 60_000,
    operation: { type: 'user.message.continue', originMessageId: 'original-task-id',
      messageId: id, agent: 'codex', text: 'Synthetic follow-up', createdAt: now },
  }, phone);
  const sent: unknown[] = [];
  const client = { room, send: async (payload: unknown, _to: unknown, options: unknown) =>
    { sent.push({ payload, options }); } };
  const query = async (peerPublicKey = phone) => handleMonitorMessage(client as never,
    { type: 'delivery.receipt.query', messageId: id, sessionId: 'phone-local-task', createdAt: now },
    { leadership: { acquire: () => true }, subscriptions: new Set(),
      publish: async () => { throw new Error('A receipt query does not start or discover a chat.'); }, peerPublicKey });

  await query(generateKeyPair().publicKey);
  client.room = 'another-room';
  await query();
  assert.deepEqual(sent, []);
  client.room = room;
  await query();
  assert.deepEqual(sent, [{ payload: { type: 'delivery.arrival', messageId: id,
    sessionId: undefined, receivedAt: inbox.get(id).stagedAt },
  options: { peerPublicKey: phone, ttlMs: 24 * 60 * 60_000 } }]);
  assert.equal(inbox.get(id).phase, 'staged');
});
