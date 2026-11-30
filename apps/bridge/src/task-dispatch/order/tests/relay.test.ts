import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { generateKeyPair } from '../../../../../../packages/core/crypto';
import type { TaskDispatch, TaskQueueEdit, TaskQueueEditResult, TaskQueueReorder, TaskQueueReorderResult }
  from '../../../../../../packages/protocol/schema';
import { rememberPublishedCatalog } from '../../../session-catalog';
import { TaskDispatchInbox } from '../../index';
import { startTaskDispatchMonitor } from '../../worker/monitor';
import { handleTaskQueueEdit, handleTaskQueueReorder } from '..';

/** A paired computer's dispatch monitor, which a test can stop and start again over the same queue. */
function computer(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'granttap-queue-reorder-'));
  const prior = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  const own = generateKeyPair(), phone = generateKeyPair().publicKey;
  const config = { relayUrl: 'ws://127.0.0.1:1', room: 'queue-reorder-fixture', role: 'machine' as const,
    deviceName: 'Fixture', senderId: 'fixture', myPublicKey: own.publicKey, mySecretKey: own.secretKey, peerPublicKey: phone };
  let incoming!: (job: TaskDispatch, key: string) => void;
  const answers: { value: TaskQueueReorderResult; session: string; options: unknown }[] = [];
  const edits: { value: TaskQueueEditResult; session: string; options: unknown }[] = [];
  const client = { room: config.room, isConnected: true, setSessionKey: () => {}, send: async () => {},
    sendSession: async (value: { type: string }, session: string, _to: string, options: unknown) => {
      if (value.type === 'task.queue.reorder.result') answers.push({ value: value as TaskQueueReorderResult, session, options });
      if (value.type === 'task.queue.edit.result') edits.push({ value: value as TaskQueueEditResult, session, options });
    },
    onTaskDispatch: (callback: typeof incoming) => { incoming = callback; return () => {}; } };
  const relay = new Map<string, string>(), delivered: string[] = [], texts: string[] = [];
  let stop = () => {};
  const start = (held: boolean) => {
    rememberPublishedCatalog(client as never, { type: 'sessions.status', machine: 'Fixture', sessions: [], generatedAt: Date.now() });
    stop = startTaskDispatchMonitor({ config, client: client as never, isLeader: () => true,
      peerAllowed: peer => peer === phone, publish: async () => {}, held: () => held,
      remote: { get: async job => relay.get(job.jobId) ?? 'queued',
        claim: async job => { relay.set(job.jobId, 'accepted'); return true; },
        finish: async (job, outcome) => { relay.set(job.jobId, outcome); } },
      deliver: async (job, beforeStart) => {
        await beforeStart(); delivered.push(job.jobId); texts.push(job.operation.text); return 'accepted';
      } });
  };
  t.after(() => {
    stop();
    if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = prior;
    rmSync(root, { recursive: true, force: true });
  });
  const base = Date.now() - 60_000;
  const offer = (n: number) => incoming({ type: 'task.dispatch', jobId: `relay-order-0${n}`, token: 'b'.repeat(64),
    sessionId: 'chat', notBefore: base + n, expiresAt: base + 86_400_000, createdAt: base + n,
    operation: { type: 'user.message', sessionId: 'chat', messageId: `relay-message-0${n}`, text: `Synthetic ${n}`,
      createdAt: base + n } }, phone);
  const until = async (predicate: () => boolean) => {
    const deadline = Date.now() + 30_000;
    while (!predicate() && Date.now() < deadline) await new Promise(next => setTimeout(next, 10));
    assert.ok(predicate());
  };
  const staged = () => new TaskDispatchInbox(join(root, 'task-dispatch'), config.room).pendingRecords().length;
  return { client, phone, answers, edits, delivered, texts, offer, until, staged, start, stop: () => stop() };
}

const request = (order: number[], extra: Partial<TaskQueueReorder> = {}): TaskQueueReorder => ({
  type: 'task.queue.reorder', requestId: `reorder-${Math.random()}`, sessionId: 'chat',
  order: order.map(n => `relay-order-0${n}`), createdAt: Date.now(), ...extra });

test('a phone reorders the queue its computer holds, hears back alone, and the order outlives the monitor', async t => {
  const f = computer(t);
  f.start(true);
  for (const n of [1, 2, 3]) f.offer(n);
  await f.until(() => f.staged() === 3);
  assert.equal(await handleTaskQueueReorder(f.client as never, request([3, 1, 2]), undefined), false);
  assert.equal(await handleTaskQueueReorder(f.client as never, request([3, 1, 2]), generateKeyPair().publicKey), false,
    'a phone that is not paired is not answered');
  assert.equal(await handleTaskQueueReorder(f.client as never, request([3, 1, 2], { createdAt: Date.now() - 180_000 }),
    f.phone), false, 'a request the phone has given up on changes nothing');
  assert.equal(f.answers.length, 0);
  assert.equal(await handleTaskQueueReorder(f.client as never, request([3, 1, 2]), f.phone), true);
  const [answer] = f.answers;
  assert.equal(answer?.value.phase, 'completed');
  assert.deepEqual(answer?.value.queue.map(entry => entry.jobId), ['relay-order-03', 'relay-order-01', 'relay-order-02']);
  assert.deepEqual([answer?.session, answer?.options], ['chat',
    { peerPublicKey: f.phone, reliable: false, urgent: true, ttlMs: 30_000 }]);

  f.stop();
  assert.equal(await handleTaskQueueReorder(f.client as never, request([1, 2]), f.phone), false,
    'with no monitor holding the queue, nothing answers');
  f.start(false);
  await f.until(() => f.delivered.length === 3);
  assert.deepEqual(f.delivered, ['relay-order-03', 'relay-order-01', 'relay-order-02']);
});

const edit = (n: number, text: string, extra: Partial<TaskQueueEdit> = {}): TaskQueueEdit => ({
  type: 'task.queue.edit', requestId: `edit-${Math.random()}`, sessionId: 'chat', jobId: `relay-order-0${n}`, text,
  createdAt: Date.now(), ...extra });

test('a phone edits a queued message its computer holds, hears back alone, and the agent gets the new text', async t => {
  const f = computer(t);
  f.start(true);
  for (const n of [1, 2]) f.offer(n);
  await f.until(() => f.staged() === 2);
  assert.equal(await handleTaskQueueEdit(f.client as never, edit(2, 'Rewritten'), generateKeyPair().publicKey), false,
    'a phone that is not paired is not answered');
  assert.equal(await handleTaskQueueEdit(f.client as never, edit(2, 'Stale', { createdAt: Date.now() - 180_000 }), f.phone),
    false, 'a request the phone has given up on changes nothing');
  assert.equal(f.edits.length, 0);
  assert.equal(await handleTaskQueueEdit(f.client as never, edit(2, 'Rewritten'), f.phone), true);
  const [answer] = f.edits;
  assert.deepEqual([answer?.value.phase, answer?.value.job?.text], ['completed', 'Rewritten']);
  assert.deepEqual([answer?.session, answer?.options], ['chat',
    { peerPublicKey: f.phone, reliable: false, urgent: true, ttlMs: 30_000 }]);

  f.stop();
  assert.equal(await handleTaskQueueEdit(f.client as never, edit(1, 'Nobody'), f.phone), false,
    'with no monitor holding the queue, nothing answers');
  f.start(false);
  await f.until(() => f.texts.length === 2);
  assert.deepEqual(f.texts, ['Synthetic 1', 'Rewritten']);
});
