import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { PeerConfig } from '../../../../../../../packages/core/relay-client';
import { TaskJobHttpError } from '../../../../../../../packages/core/task-job-http';
import { relayTaskJobRemote } from '../../remote';
import { generateKeyPair } from '../../../../../../../packages/core/crypto';
import type { TaskDispatch } from '../../../../../../../packages/protocol/schema';
import { TaskDispatchInbox } from '../../../index';
import { TaskDispatchWorker, type WorkerOptions } from '../../index';
import { transferLookupDue } from '../../../../task-network/source';

const MINUTE = 60_000;

function queue(t: TestContext, chats: number, remote?: WorkerOptions['remote']) {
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
    remote: remote ?? {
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

const config = { relayUrl: 'wss://relay.example', room: 'fixture-room', myPublicKey: generateKeyPair().publicKey } as PeerConfig;
const receipt = (id: string, state: string) => Response.json({ job: { id, state, notBefore: 0, expiresAt: 86_400_000 } });

test('15 simultaneous jobs leave room for other connections and stop polling missing or finished tasks', async t => {
  let active = 0, peak = 0, reads = 0;
  const remote = relayTaskJobRemote(config, async url => {
    const id = new URL(String(url)).pathname.split('/').pop()!;
    reads++; active++; peak = Math.max(active, peak);
    await setImmediate();
    active--;
    if (id === 'lookup-job-0') return new Response(null, { status: 404 });
    return receipt(id, id === 'lookup-job-1' ? 'queued' : 'completed');
  });
  const f = queue(t, 15, remote);
  for (let elapsed = 0; elapsed < 2 * MINUTE; elapsed += 1_300) await f.worker.tick(f.now + elapsed);
  assert.ok(peak <= 3, 'maximum three simultaneous metadata reads, observed ' + peak);
  assert.equal(reads, 15);
  assert.deepEqual(f.inbox.pendingRecords().map(record => record.job.jobId), ['lookup-job-1']);
  assert.equal(f.inbox.status('lookup-job-0')?.phase, 'cancelled');
  await f.worker.tick(f.now + 5 * MINUTE);
  assert.equal(reads, 16);
});

test('an overloaded relay pauses queued reads without turning an outage into a missing job', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  let calls = 0, overloaded = true;
  const remote = relayTaskJobRemote(config, async () => {
    calls++;
    return overloaded ? new Response(null, { status: 503 }) : receipt('lookup-job-0', 'queued');
  });
  const pass = () => Promise.all(Array.from({ length: 15 }, (_, i) =>
    assert.rejects(remote.get({ jobId: 'lookup-job-' + i }), TaskJobHttpError)));
  await pass();
  const first = calls;
  assert.ok(first <= 3, 'requests after overload: ' + first);
  t.mock.timers.tick(1_300);
  await pass();
  assert.equal(calls, first);
  overloaded = false;
  t.mock.timers.tick(30_000);
  assert.equal(await remote.get({ jobId: 'lookup-job-0' }), 'queued');
});

test('successes stay uncached and a pending lookup cannot block a claim', async () => {
  let state = 'queued', reads = 0;
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const remote = relayTaskJobRemote(config, async (_url, init) => {
    if (init?.method === 'POST') state = 'accepted';
    const response = receipt('lookup-job-0', state);
    if (init?.method === 'GET' && ++reads <= 3) await wait;
    return response;
  });
  const job = { jobId: 'lookup-job-0', token: 'fixture' } as TaskDispatch;
  const pending = Promise.all([remote.get(job), remote.get(job), remote.get(job)]);
  await setImmediate();
  try { assert.equal(await remote.claim(job, 'fixture-claim'), true); }
  finally { release(); }
  await pending;
  assert.equal(await remote.get(job), 'accepted');
  state = 'completed';
  assert.equal(await remote.get(job), 'completed');
});

test('an expired or missing job stays stopped while Windows refuses its journal write', async t => {
  let reads = 0;
  const remote = relayTaskJobRemote(config, async url => {
    reads++;
    const id = new URL(String(url)).pathname.split('/').pop()!;
    return id === 'lookup-job-0' ? new Response(null, { status: 404 }) : receipt(id, 'expired');
  });
  const f = queue(t, 2, remote);
  f.ready = true;
  const transition = f.inbox.transition.bind(f.inbox);
  let blocked = true;
  f.inbox.transition = (id, phase, details) => {
    if (blocked && phase === 'cancelled') throw Object.assign(new Error('journal unavailable'), { code: 'EPERM' });
    return transition(id, phase, details);
  };
  await f.run(0, MINUTE);
  assert.equal(reads, 2, 'retry the local write only');
  assert.equal(f.inbox.pendingRecords().length, 2);
  blocked = false;
  await f.run(MINUTE, 2 * MINUTE);
  assert.equal(f.inbox.pendingRecords().length, 0);
  assert.equal(reads, 2);
  assert.deepEqual(f.started, []);
});

test('a locally expired offer never starts even with an earlier queued reading', async t => {
  const f = queue(t, 1);
  await f.worker.tick(f.jobs[0]!.expiresAt - 500);
  f.ready = true;
  await f.worker.tick(f.jobs[0]!.expiresAt);
  assert.equal(f.claims, 0);
  assert.equal(f.asked.length, 1);
  assert.deepEqual(f.started, []);
  assert.equal(f.inbox.status(f.jobs[0]!.jobId)?.phase, 'cancelled');
});

test('43 timer and WebSocket passes in one minute, 7 absent, 5 expired, 3 waiting and a blocked journal', async t => {
  const reads = new Map<string, number>();
  const remote = relayTaskJobRemote(config, async (url, init) => {
    assert.equal(init?.method, 'GET');
    const id = new URL(String(url)).pathname.split('/').pop()!, index = Number(id.split('-').pop());
    reads.set(id, (reads.get(id) ?? 0) + 1);
    if (index < 7) return new Response(null, { status: 404 });
    return receipt(id, index < 12 ? 'expired' : 'queued');
  });
  const f = queue(t, 15, remote);
  let refusedWrites = 0;
  const transition = f.inbox.transition.bind(f.inbox);
  f.inbox.transition = (id, phase, details) => {
    if (phase !== 'cancelled') return transition(id, phase, details);
    refusedWrites++;
    throw Object.assign(new Error('Journal unavailable'), { code: 'EPERM' });
  };
  const timers = Array.from({ length: 30 }, (_, i) => 2_000 * i);
  const offers = Array.from({ length: 13 }, (_, i) => 1_000 + 4_500 * i);
  for (const offset of [...timers, ...offers].sort((a, b) => a - b)) await f.worker.tick(f.now + offset);
  assert.ok(refusedWrites > 12, 'the local writes were retried');
  assert.equal(f.inbox.pendingRecords().length, 15);
  assert.equal(reads.size, 15);
  assert.equal([...reads.values()].reduce((sum, count) => sum + count, 0), 15);
  assert.deepEqual(f.started, []);
});
