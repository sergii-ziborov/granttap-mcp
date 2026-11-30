import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { generateKeyPair } from '../../../../../../packages/core/crypto';
import type { TaskDispatch, TaskQueueReorder } from '../../../../../../packages/protocol/schema';
import { TaskDispatchInbox } from '../../index';
import { TaskDispatchWorker } from '../../worker';
import { TaskQueueOrder, reorderChatQueue } from '..';

const room = 'queue-order-room';

/** A computer's queue for one chat, opened again on demand as a restarted monitor would. */
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'granttap-queue-order-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const phone = generateKeyPair().publicKey, base = Date.now() - 60_000, relay = new Map<string, string>();
  const open = () => ({ inbox: new TaskDispatchInbox(root, room), order: new TaskQueueOrder(root, room) });
  let queue = open();
  const job = (n: number, chat = 'chat', extra: Partial<TaskDispatch> = {}): TaskDispatch => ({
    type: 'task.dispatch', jobId: `order-job-0${n}`, token: 'a'.repeat(64), sessionId: chat,
    notBefore: base + n * 1_000, expiresAt: base + 86_400_000, createdAt: base + n * 1_000,
    operation: { type: 'user.message', sessionId: chat, messageId: `order-message-0${n}`, text: `Synthetic ${n}`,
      createdAt: base + n * 1_000 }, ...extra });
  const stage = (n: number, chat = 'chat', peer = phone, extra: Partial<TaskDispatch> = {}) =>
    queue.inbox.stage(job(n, chat, extra), peer);
  const reorder = (order: number[], peer = phone, sessionId = 'chat') => reorderChatQueue({
    type: 'task.queue.reorder', requestId: `reorder-${Math.random()}`, sessionId,
    order: order.map(n => `order-job-0${n}`), createdAt: Date.now() } satisfies TaskQueueReorder,
  { ...queue, keyOf: job => job.sessionId ?? 'new', peer });
  const delivered: string[] = [];
  /** `during` runs while a job is handed over, before its attempt is recorded. */
  let during: ((job: TaskDispatch) => void) | undefined, after: ((job: TaskDispatch) => void) | undefined;
  const worker = () => new TaskDispatchWorker({ ...queue, connected: () => true, authorized: () => true, ready: () => true,
    remote: { get: async item => relay.get(item.jobId) ?? 'queued',
      claim: async item => { relay.set(item.jobId, 'accepted'); return true; },
      finish: async (item, outcome) => { relay.set(item.jobId, outcome); } },
    deliver: async (item, beforeStart) => {
      during?.(item); await beforeStart(); after?.(item); delivered.push(item.jobId); return 'accepted';
    } });
  const drain = async (passes: number) => { const running = worker(); for (let pass = 0; pass < passes; pass++) await running.tick(); };
  return { base, phone, stage, reorder, delivered, drain, queue: () => queue, restart: () => { queue = open(); },
    during: (hook: typeof during) => { during = hook; }, after: (hook: typeof after) => { after = hook; } };
}

const ids = (numbers: number[]) => numbers.map(n => `order-job-0${n}`);

test("a chat's messages start in the order the person gave them, and the answer reports that order", async t => {
  const f = fixture(t);
  for (const n of [1, 2, 3]) f.stage(n);
  const answer = f.reorder([3, 1, 2]);
  assert.equal(answer.phase, 'completed');
  assert.equal(answer.reason, undefined);
  assert.deepEqual(answer.queue.map(entry => entry.jobId), ids([3, 1, 2]));
  assert.deepEqual(answer.queue.map(entry => entry.queuedAt), [1, 2, 3].map(n => f.base + n * 1_000),
    'the moved messages trade the places they held, so the phone can sort by them');
  assert.deepEqual(answer.queue.map(entry => [entry.messageId, entry.started]),
    [[`order-message-03`, false], [`order-message-01`, false], [`order-message-02`, false]]);
  await f.drain(3);
  assert.deepEqual(f.delivered, ids([3, 1, 2]));
  assert.equal(f.reorder([1, 2]).reason, 'missing', 'finished messages are no longer held here');
});

test('a started message, or one not held here for that chat and phone, refuses the whole reorder', async t => {
  const f = fixture(t), stranger = generateKeyPair().publicKey;
  for (const n of [1, 2, 3]) f.stage(n);
  f.stage(4, 'chat', stranger);
  f.stage(5, 'other-chat');
  f.stage(6, 'chat', f.phone, { deliveryMode: 'immediate' });
  const { inbox, order } = f.queue();
  inbox.reserveClaim('order-job-01');
  inbox.transition('order-job-01', 'claimed');
  const revision = order.read().revision;
  const started = f.reorder([2, 1]);
  assert.deepEqual([started.phase, started.reason], ['refused', 'started']);
  assert.deepEqual(started.queue.map(entry => [entry.jobId, entry.started]),
    [['order-job-06', true], ['order-job-01', true], ['order-job-02', false], ['order-job-03', false]],
    'the answer shows the queue as it stands, released and started messages first, without other phones or chats');
  assert.equal(f.reorder([6, 2]).reason, 'started', 'a message released with Send now has left the queue');
  assert.equal(f.reorder([3, 9]).reason, 'missing');
  assert.equal(f.reorder([4, 3]).reason, 'missing', "another phone's message is not this phone's to move");
  assert.equal(f.reorder([5, 3]).reason, 'missing', 'a message of another chat stays in its own queue');
  assert.equal(order.read().revision, revision, 'a refusal saves nothing');
  const moved = f.reorder([3, 2]);
  assert.equal(moved.phase, 'completed', 'messages that have not started can still trade places');
  assert.deepEqual(moved.queue.map(entry => entry.jobId), ids([6, 1, 3, 2]));
  assert.equal(f.reorder([3, 2]).phase, 'completed');
  assert.equal(order.read().revision, revision + 1, 'asking for the order already kept writes nothing');
});

test('the order outlives a monitor restart, and an unreadable order file falls back to creation order', async t => {
  const f = fixture(t);
  for (const n of [1, 2, 3]) f.stage(n);
  assert.equal(f.reorder([2, 3, 1]).phase, 'completed');
  f.restart();
  await f.drain(3);
  assert.deepEqual(f.delivered, ids([2, 3, 1]));

  const g = fixture(t);
  for (const n of [1, 2]) g.stage(n);
  assert.equal(g.reorder([2, 1]).phase, 'completed');
  writeFileSync(g.queue().order.path, JSON.stringify({ value: { revision: 7, places: {} }, digest: 'damaged' }));
  g.restart();
  await g.drain(2);
  assert.deepEqual(g.delivered, ids([1, 2]));
});

test('a reorder that lands while the first message is handed over makes it wait for the next pass', async t => {
  const f = fixture(t);
  for (const n of [1, 2]) f.stage(n);
  let answer: ReturnType<typeof f.reorder> | undefined;
  f.during(job => { if (!answer && job.jobId === 'order-job-01') answer = f.reorder([2, 1]); });
  await f.drain(1);
  assert.equal(answer?.phase, 'completed');
  assert.deepEqual(f.delivered, [], 'the message that lost its turn did not start');
  const first = f.queue().inbox.get('order-job-01');
  assert.deepEqual([first.phase, first.claimId], ['staged', undefined], 'nor was it claimed on the relay');
  await f.drain(2);
  assert.deepEqual(f.delivered, ids([2, 1]));

  const g = fixture(t);
  for (const n of [1, 2]) g.stage(n);
  let late: ReturnType<typeof g.reorder> | undefined;
  g.after(job => { if (job.jobId === 'order-job-01') late = g.reorder([2, 1]); });
  await g.drain(2);
  assert.deepEqual([late?.phase, late?.reason], ['refused', 'started'], 'once its attempt is recorded it has started');
  assert.deepEqual(g.delivered, ids([1, 2]));
});

test("an older phone's queue keeps creation order, and its own moves land among the computer's places", async t => {
  const f = fixture(t);
  for (const n of [3, 1, 2]) f.stage(n);
  await f.drain(3);
  assert.deepEqual(f.delivered, ids([1, 2, 3]));
  assert.equal(existsSync(f.queue().order.path), false, 'without a reorder nothing is written');

  const g = fixture(t);
  for (const n of [1, 2, 3]) g.stage(n);
  assert.equal(g.reorder([3, 1, 2]).phase, 'completed');
  // Moved on the phone before reaching the computer: a new job whose creation time sits between neighbours.
  g.stage(4, 'chat', g.phone, { createdAt: g.base + 1_500, notBefore: g.base + 1_500 });
  await g.drain(4);
  assert.deepEqual(g.delivered, ids([3, 4, 1, 2]));
});

test('messages created in the same millisecond still take the requested order', async t => {
  const f = fixture(t), at = { createdAt: Date.now() - 1_000, notBefore: Date.now() - 1_000 };
  for (const n of [1, 2, 3]) f.stage(n, 'chat', f.phone, at);
  const answer = f.reorder([3, 2, 1]);
  assert.deepEqual(answer.queue.map(entry => entry.jobId), ids([3, 2, 1]));
  assert.deepEqual(answer.queue.map(entry => entry.queuedAt), [0, 1, 2].map(step => at.createdAt + step));
  await f.drain(3);
  assert.deepEqual(f.delivered, ids([3, 2, 1]));
});

test('a reorder the computer cannot save moves nothing and says so', async t => {
  const f = fixture(t);
  for (const n of [1, 2]) f.stage(n);
  // Stands in for a full disk: the order file cannot be replaced.
  const path = f.queue().order.path;
  mkdirSync(path); writeFileSync(join(path, 'occupied'), '');
  const answer = f.reorder([2, 1]);
  assert.deepEqual([answer.phase, answer.reason], ['refused', 'unavailable']);
  assert.deepEqual(answer.queue.map(entry => entry.jobId), ids([1, 2]), 'the answer still shows the queue as it stands');
  await f.drain(2);
  assert.deepEqual(f.delivered, ids([1, 2]));
});
