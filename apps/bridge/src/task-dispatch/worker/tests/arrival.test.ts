import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { generateKeyPair } from '../../../../../../packages/core/crypto';
import { Payload, type TaskDispatch } from '../../../../../../packages/protocol/schema';
import { startTaskDispatchMonitor } from '../monitor';
import { TaskDispatchInbox } from '../../index';
import { queueWaitNotices } from '../wait-notices';
import { arrivalNotices } from '../wait-notices/arrival';
import { relayTaskJobRemote } from '../remote';

test('a queued message reports its arrival once, while its chat keeps it waiting', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-arrival-'));
  const prior = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  let stop = () => {};
  t.after(() => {
    stop();
    if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = prior;
    rmSync(root, { recursive: true, force: true });
  });
  const own = generateKeyPair(), peer = generateKeyPair();
  const config = { relayUrl: 'ws://127.0.0.1:1', room: 'arrival-fixture', role: 'machine' as const, deviceName: 'Fixture',
    senderId: 'fixture', myPublicKey: own.publicKey, mySecretKey: own.secretKey, peerPublicKey: peer.publicKey };
  let incoming!: (job: TaskDispatch, key: string) => void;
  const sent: Array<{ payload: unknown; peer?: string }> = [];
  const client = { room: config.room, isConnected: true, setSessionKey: () => {},
    onTaskDispatch: (callback: typeof incoming) => { incoming = callback; return () => {}; },
    send: async (payload: unknown, _to: string, options: { peerPublicKey?: string }) => {
      sent.push({ payload, peer: options.peerPublicKey });
    } };
  let claims = 0, reads = 0;
  const remote = relayTaskJobRemote(config, async (_url, init) => {
    if (init?.method === 'GET') reads++;
    else claims++;
    return new Response(null, { status: 503 });
  });
  stop = startTaskDispatchMonitor({ config, client: client as never, isLeader: () => true, peerAllowed: () => true,
    publish: async () => {}, remote, deliver: async () => 'accepted' });
  const now = Date.now();
  const job: TaskDispatch = { type: 'task.dispatch', jobId: 'arrival-job-01', token: 'a'.repeat(64), sessionId: 'arrival-chat',
    notBefore: now + 60_000, expiresAt: now + 120_000, createdAt: now,
    operation: { type: 'user.message', messageId: 'arrival-message-01', sessionId: 'arrival-chat', text: 'Synthetic task', createdAt: now } };
  incoming(job, peer.publicKey);
  incoming(job, peer.publicKey);
  await new Promise(next => setImmediate(next));
  incoming(job, peer.publicKey);
  await new Promise(next => setImmediate(next));
  assert.equal(reads, 1, 'a repeated offer cannot force a fresh HTTP request during overload');
  const arrivals = sent.filter(item => (item.payload as { type: string }).type === 'delivery.arrival');
  assert.equal(arrivals.length, 1, 'the relay repeats offers; the phone hears about the first');
  assert.equal(arrivals[0]?.peer, peer.publicKey);
  assert.equal(Payload.safeParse(arrivals[0]?.payload).success, true);
  assert.equal((arrivals[0]?.payload as { messageId: string }).messageId, 'arrival-message-01');
  assert.equal(claims, 0, 'arriving is not starting');
});


test('a lost arrival notice is sent again on the next offer, and after a restart, with the time the message came', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-arrival-again-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const peer = generateKeyPair().publicKey, now = Date.now();
  const inbox = new TaskDispatchInbox(root, 'arrival-fixture');
  const job: TaskDispatch = { type: 'task.dispatch', jobId: 'arrival-job-02', token: 'a'.repeat(64), sessionId: 'arrival-chat',
    notBefore: now + 60_000, expiresAt: now + 120_000, createdAt: now,
    operation: { type: 'user.message', messageId: 'arrival-message-02', sessionId: 'arrival-chat', text: 'Synthetic task', createdAt: now } };
  assert.equal(inbox.stage(job, peer), 'staged');
  const { stagedAt } = inbox.get(job.jobId);
  let online = false;
  const sent: number[] = [];
  const client = { send: async (payload: { receivedAt: number }) => {
    if (!online) throw new Error('relay not connected');
    sent.push(payload.receivedAt);
  } } as never;
  const settle = () => new Promise(next => setImmediate(next));
  const announce = arrivalNotices(client, inbox, 'computer');
  announce(job, peer); await settle();
  assert.deepEqual(sent, []);
  online = true;
  announce(job, peer); await settle();
  announce(job, peer); await settle();
  assert.deepEqual(sent, [stagedAt], 'sent once it can leave, then never again');
  arrivalNotices(client, new TaskDispatchInbox(root, 'arrival-fixture'), 'computer')(job, peer); await settle();
  assert.deepEqual(sent, [stagedAt, stagedAt], 'a restarted monitor does not know whether the notice left');
  inbox.transition(job.jobId, 'claimed');
  arrivalNotices(client, inbox, 'computer')(job, peer); await settle();
  assert.equal(sent.length, 2, 'a started message has its delivery receipt');
});

test('a desktop writer wait is a scoped status for the original message', async () => {
  const sent: Array<{ payload: unknown; peer?: string }> = [];
  const report = queueWaitNotices({ send: async (payload: unknown, _to: string, options: { peerPublicKey?: string }) => {
    sent.push({ payload, peer: options.peerPublicKey });
  } } as never, 'computer');
  const now = Date.now();
  const job: TaskDispatch = { type: 'task.dispatch', jobId: 'writer-wait-01', token: 'a'.repeat(64),
    sessionId: 'desktop-chat', notBefore: now, expiresAt: now + 120_000, createdAt: now,
    operation: { type: 'user.message', sessionId: 'desktop-chat', messageId: 'writer-message-01', text: 'Synthetic', createdAt: now } };
  report(job, 'controller', 'writer');
  report(job, 'controller', 'writer');
  assert.equal(sent.length, 1);
  const notice = sent[0];
  assert.ok(notice);
  assert.equal(notice.peer, 'controller');
  const payload = Payload.parse(notice.payload);
  assert.ok(payload.type === 'agent.event');
  assert.equal(payload.kind, 'status');
  assert.equal(payload.sessionId, 'desktop-chat');
  assert.equal(payload.originMessageId, 'writer-message-01');
  assert.equal(payload.queueWaitReason, 'codex-writer');
});

test('a Claude task refused for its workspace records a durable workspace failure for an offline phone', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-workspace-refusal-'));
  const prior = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  let stop = () => {};
  t.after(() => {
    stop();
    if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = prior;
    rmSync(root, { recursive: true, force: true });
  });
  const own = generateKeyPair(), peer = generateKeyPair();
  const config = { relayUrl: 'ws://127.0.0.1:1', room: 'refusal-fixture', role: 'machine' as const, deviceName: 'Fixture',
    senderId: 'fixture', myPublicKey: own.publicKey, mySecretKey: own.secretKey, peerPublicKey: peer.publicKey };
  let incoming!: (job: TaskDispatch, key: string) => void;
  const sent: unknown[] = [];
  const client = { room: config.room, isConnected: true,
    onTaskDispatch: (callback: typeof incoming) => { incoming = callback; return () => {}; },
    send: async (payload: unknown) => { sent.push(payload); } };
  type Outcome = { state: string; code?: string };
  let finish!: (outcome: Outcome) => void;
  const terminal = new Promise<Outcome>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('Workspace job did not settle')), 3_000);
    t.after(() => clearTimeout(deadline));
    finish = resolve;
  });
  stop = startTaskDispatchMonitor({ config, client: client as never, isLeader: () => true, peerAllowed: () => true,
    publish: async () => {}, remote: { get: async () => 'queued', claim: async () => true,
      finish: async (_job, state, code) => { finish({ state, code }); } } });
  const now = Date.now();
  const job: TaskDispatch = { type: 'task.dispatch', jobId: 'workspace-job-01', token: 'a'.repeat(64),
    notBefore: now, expiresAt: now + 120_000, createdAt: now,
    operation: { type: 'user.message', messageId: 'workspace-job-01', taskOriginId: 'workspace-job-01',
      agent: 'claude', cwd: join(root, 'not-advertised'), projectId: 'missing-project', text: 'Synthetic', createdAt: now } };
  incoming(job, peer.publicKey);
  assert.deepEqual(await terminal, { state: 'failed', code: 'workspace_unavailable' });
  const receipt = sent.map(item => Payload.parse(item)).find(item => item.type === 'delivery.receipt');
  assert.ok(receipt?.status === 'rejected');
  assert.match(receipt.error ?? '', /not one of the agent workspaces/);
});

test('an older relay finishes the same refused attempt with its supported failure code', async () => {
  const key = generateKeyPair();
  const config = { relayUrl: 'ws://127.0.0.1:1', room: 'old-relay-fixture', role: 'machine' as const,
    deviceName: 'Fixture', senderId: 'fixture', myPublicKey: key.publicKey, mySecretKey: key.secretKey,
    peerPublicKey: generateKeyPair().publicKey };
  const now = Date.now();
  const job: TaskDispatch = { type: 'task.dispatch', jobId: 'workspace-job-old-relay', token: 'a'.repeat(64),
    notBefore: now, expiresAt: now + 120_000, createdAt: now,
    operation: { type: 'user.message', messageId: 'workspace-job-old-relay', text: 'Synthetic', createdAt: now } };
  const attempts: Array<{ claimId: string; resultCode: string }> = [];
  const request: typeof fetch = async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    attempts.push({ claimId: body.claimId, resultCode: body.resultCode });
    if (body.resultCode === 'workspace_unavailable') return new Response(null, { status: 400 });
    return Response.json({ job: { id: job.jobId, state: body.state, resultCode: body.resultCode,
      notBefore: job.notBefore, expiresAt: job.expiresAt } });
  };
  await relayTaskJobRemote(config, request).finish(job, 'failed', 'workspace_unavailable', 'same-claim');
  assert.deepEqual(attempts, [
    { claimId: 'same-claim', resultCode: 'workspace_unavailable' },
    { claimId: 'same-claim', resultCode: 'delivery_failed' },
  ]);
});
