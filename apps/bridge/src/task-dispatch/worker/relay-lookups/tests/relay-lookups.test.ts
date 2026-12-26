import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { generateKeyPair } from '../../../../../../../packages/core/crypto';
import type { TaskDispatch } from '../../../../../../../packages/protocol/schema';
import { TaskDispatchInbox } from '../../../index';
import { TaskDispatchWorker, type WorkerOptions } from '../../index';
import { transferLookupDue } from '../../../../task-network/source';

const MINUTE = 60_000;

function queue(t: TestContext, chats: number) {
  const root = mkdtempSync(join(tmpdir(), 'granttap-lookups-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const inbox = new TaskDispatchInbox(root, 'fixture-room'), peer = generateKeyPair().publicKey, now = Date.now();
  const jobs = Array.from({ length: chats }, (_, index): TaskDispatch => ({ type: 'task.dispatch',
    jobId: `lookup-job-${index}`, token: 'a'.repeat(64), sessionId: `chat-${index}`, notBefore: now,
    expiresAt: now + 86_400_000, createdAt: now + index,
    operation: { type: 'user.message', sessionId: `chat-${index}`, messageId: `lookup-job-${index}`, text: 'Synthetic', createdAt: now } }));
  for (const job of jobs) inbox.stage(job, peer);
  const f = { inbox, jobs, now, states: new Map<string, string>(), asked: [] as string[], claims: 0, claimed: true,
    started: [] as string[], ready: false, away: false, error: undefined as Error | undefined };
  const options: WorkerOptions = { inbox, connected: () => true, authorized: () => true, ready: () => f.ready, away: () => f.away,
    remote: {
      get: async job => { f.asked.push(job.jobId); if (f.error) throw f.error; return f.states.get(job.jobId) ?? 'queued'; },
      claim: async () => { f.claims++; return f.claimed; }, finish: async () => {} },
    deliver: async (job, beforeStart) => { await beforeStart(); f.started.push(job.jobId); return 'accepted'; } };
  const worker = new TaskDispatchWorker(options);
  /** Two-second passes from `from` until `to`, as the monitor makes them. */
  const run = async (from: number, to: number) => { for (let at = from; at < to; at += 2_000) await worker.tick(now + at); };
  return Object.assign(f, { worker, run });
}

test('waiting messages are asked about every five minutes, not on every pass', async t => {
  const f = queue(t, 6);
  await f.run(0, 10 * MINUTE);
  assert.equal(f.asked.length, 12, 'six messages, twice in ten minutes; it was 1,800 requests');
  f.away = true; f.asked.length = 0;
  await f.run(10 * MINUTE, 40 * MINUTE);
  assert.equal(f.asked.length, 12, 'without a phone on the screen every fifteen minutes');
});

test('a message is asked about again right before it starts, and one cancelled meanwhile never starts', async t => {
  const f = queue(t, 2);
  await f.run(0, MINUTE);
  f.states.set(f.jobs[0]!.jobId, 'cancelled'); f.ready = true; f.asked.length = 0;
  await f.worker.tick(f.now + MINUTE);
  assert.deepEqual(f.asked.sort(), f.jobs.map(job => job.jobId));
  assert.deepEqual(f.started, [f.jobs[1]!.jobId]);
  assert.equal(f.inbox.status(f.jobs[0]!.jobId)?.phase, 'cancelled');
});

test('a waiting message that was cancelled or expired leaves the queue without its chat becoming free', async t => {
  const f = queue(t, 2);
  await f.worker.tick(f.now);
  f.states.set(f.jobs[0]!.jobId, 'cancelled'); f.states.set(f.jobs[1]!.jobId, 'expired');
  await f.run(2_000, 5 * MINUTE + 2_000);
  assert.deepEqual(f.jobs.map(job => f.inbox.status(job.jobId)?.phase), ['cancelled', 'cancelled']);
  f.asked.length = 0;
  await f.run(6 * MINUTE, 30 * MINUTE);
  assert.equal(f.asked.length, 0, 'and is never asked about again');
});

test('a claim the relay keeps refusing is retried slowly, and starts once it is granted', async t => {
  const f = queue(t, 1);
  f.ready = true; f.claimed = false;
  await f.run(0, 10 * MINUTE);
  assert.ok(f.claims >= 5 && f.claims <= 25, `${f.claims} claims in ten minutes; it was 300`);
  f.claimed = true;
  await f.run(10 * MINUTE, 11 * MINUTE);
  assert.deepEqual(f.started, [f.jobs[0]!.jobId]);
});

test('a relay that fails is asked again on the next pass, then more slowly, and delivery resumes within half a minute', async t => {
  const f = queue(t, 1);
  f.ready = true; f.error = new Error('Synthetic relay 503');
  await f.run(0, 4_000);
  assert.equal(f.asked.length, 2);
  await f.run(4_000, 5 * MINUTE);
  assert.ok(f.asked.length <= 16, `${f.asked.length} requests in five minutes; it was 150`);
  f.error = undefined;
  await f.run(5 * MINUTE, 5.5 * MINUTE + 2_000);
  assert.deepEqual(f.started, [f.jobs[0]!.jobId]);
});

test('a transfer to another computer is followed closely at first and rarely while that computer is away', () => {
  const count = (from: number, to: number) => {
    let asked: number | undefined, times = 0;
    for (let at = from; at < to; at += 2_000) if (transferLookupDue(0, asked, at)) { asked = at; times++; }
    return times;
  };
  assert.equal(count(0, MINUTE), 30);
  assert.equal(count(10 * MINUTE, 20 * MINUTE), 20);
  assert.equal(count(120 * MINUTE, 180 * MINUTE), 12);
});
