import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { generateKeyPair } from '../../../../../../packages/core/crypto';
import type { TaskDispatch, TaskQueueEdit, TaskQueueReorder } from '../../../../../../packages/protocol/schema';
import { TaskDispatchInbox } from '../../index';
import { TaskDispatchWorker } from '../../worker';
import { TaskQueueOrder, editQueuedJob, reorderChatQueue } from '..';

const room = 'queue-order-room';

/**
 * A computer's queue for one chat, opened again on demand as a restarted monitor would, with a worker that
 * records each job it hands over (`handed`, with its text) and hooks around the moment its start is recorded.
 */
export function queueFixture(t: TestContext) {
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
  const context = (peer: string) => ({ ...queue, keyOf: (item: TaskDispatch) => item.sessionId ?? 'new', peer });
  const reorder = (order: number[], peer = phone, sessionId = 'chat') => reorderChatQueue({
    type: 'task.queue.reorder', requestId: `reorder-${Math.random()}`, sessionId,
    order: order.map(n => `order-job-0${n}`), createdAt: Date.now() } satisfies TaskQueueReorder, context(peer));
  const edit = (n: number, text: string, peer = phone, sessionId = 'chat') => editQueuedJob({
    type: 'task.queue.edit', requestId: `edit-${Math.random()}`, sessionId, jobId: `order-job-0${n}`, text,
    createdAt: Date.now() } satisfies TaskQueueEdit, context(peer));
  const delivered: string[] = [], handed: TaskDispatch[] = [];
  /** `during` runs while a job is handed over, before its attempt is recorded. */
  let during: ((job: TaskDispatch) => void) | undefined, after: ((job: TaskDispatch) => void) | undefined;
  const worker = () => new TaskDispatchWorker({ ...queue, connected: () => true, authorized: () => true, ready: () => true,
    remote: { get: async item => relay.get(item.jobId) ?? 'queued',
      claim: async item => { relay.set(item.jobId, 'accepted'); return true; },
      finish: async (item, outcome) => { relay.set(item.jobId, outcome); } },
    deliver: async (item, beforeStart) => {
      during?.(item); await beforeStart(); after?.(item); delivered.push(item.jobId); handed.push(item); return 'accepted';
    } });
  const drain = async (passes: number) => { const running = worker(); for (let pass = 0; pass < passes; pass++) await running.tick(); };
  return { base, phone, stage, reorder, edit, delivered, handed, drain, queue: () => queue, restart: () => { queue = open(); },
    during: (hook: typeof during) => { during = hook; }, after: (hook: typeof after) => { after = hook; } };
}

export const ids = (numbers: number[]) => numbers.map(n => `order-job-0${n}`);
