import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { generateKeyPair } from '../../../../../../packages/core/crypto';
import { Payload, type SessionInfo, type TaskDispatch, type TaskQueueControlResult, type UserMessage }
  from '../../../../../../packages/protocol/schema';
import { rememberPublishedCatalog } from '../../../session-catalog';
import { TaskDispatchInbox } from '../../index';
import type { WorkerOptions } from '../../worker';
import { startTaskDispatchMonitor } from '../../worker/monitor';
import { handleQueuedMessage, handleTaskQueueControl } from '..';

/** A paired computer's queue fed straight from a phone, with no relay behind it: any relay call fails the test. */
export function directComputer(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'granttap-direct-queue-'));
  const prior = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  const own = generateKeyPair(), phone = generateKeyPair().publicKey;
  const config = { relayUrl: 'ws://127.0.0.1:1', room: 'direct-queue-fixture', role: 'machine' as const,
    deviceName: 'Fixture', senderId: 'fixture', myPublicKey: own.publicKey, mySecretKey: own.secretKey, peerPublicKey: phone };
  const sent: { payload: Payload; peer?: string }[] = [];
  const client = { room: config.room, isConnected: true, setSessionKey: () => {}, onTaskDispatch: () => () => {},
    send: async (payload: unknown, _to: string, options: { peerPublicKey?: string }) => {
      sent.push({ payload: Payload.parse(payload), peer: options.peerPublicKey });
    }, sendSession: async () => {} };
  const delivered: TaskDispatch[] = [], relayCalls: string[] = [];
  let outcome: WorkerOptions['deliver'] = async (job, beforeStart) => { await beforeStart(); delivered.push(job); return 'accepted'; };
  const relay = (name: string) => async () => { relayCalls.push(name); throw new Error('No relay holds this job'); };
  let stop = () => {};
  const start = (state: SessionInfo['state'] = 'idle') => {
    setState(state);
    stop = startTaskDispatchMonitor({ config, client: client as never, isLeader: () => true,
      peerAllowed: peer => peer === phone, publish: async () => {},
      remote: { get: relay('get'), claim: relay('claim'), finish: relay('finish') },
      deliver: (...input) => outcome(...input) });
  };
  const setState = (state: SessionInfo['state']) => rememberPublishedCatalog(client as never, { type: 'sessions.status',
    machine: 'Fixture', generatedAt: Date.now(),
    sessions: [{ sessionId: 'chat', agent: 'claude', title: 'Chat', state, cwd: root, updatedAt: Date.now() } as never] });
  t.after(() => {
    stop();
    if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = prior;
    rmSync(root, { recursive: true, force: true });
  });
  const base = Date.now() - 60_000, id = (n: number) => `direct-message-0${n}`;
  const message = (n: number, extra: Partial<UserMessage> = {}): UserMessage => ({ type: 'user.message', messageId: id(n),
    sessionId: 'chat', text: `Synthetic ${n}`, createdAt: base + n, queue: { place: base + n }, ...extra });
  const write = (n: number, extra: Partial<UserMessage> = {}, peer = phone) => handleQueuedMessage(message(n, extra), peer);
  const control = async (n: number, action: 'cancel' | 'release', peer = phone) => {
    const from = sent.length;
    const handled = await handleTaskQueueControl(client as never,
      { type: 'task.queue.control', requestId: `control-${Math.random()}`, jobId: id(n), action, createdAt: Date.now() }, peer);
    const answer = sent.slice(from).map(item => item.payload).find(item => item.type === 'task.queue.control.result');
    return handled ? answer as TaskQueueControlResult : undefined;
  };
  const until = async (predicate: () => boolean) => {
    const deadline = Date.now() + 20_000;
    while (!predicate() && Date.now() < deadline) await new Promise(next => setTimeout(next, 10));
    assert.ok(predicate());
  };
  /** What the phone was told about a message, in order. */
  const told = (n: number) => sent.flatMap(({ payload, peer }) => {
    if (peer !== phone) return [];
    if (payload.type === 'delivery.arrival' && payload.messageId === id(n)) return ['arrived'];
    return payload.type === 'delivery.receipt' && payload.messageId === id(n) ? [payload.error ?? payload.status] : [];
  });
  return { root, client, config, phone, sent, delivered, relayCalls, id, base, write, control, until, told, start, setState,
    stop: () => stop(), answer: (next: WorkerOptions['deliver']) => { outcome = next; },
    inbox: () => new TaskDispatchInbox(join(root, 'task-dispatch'), config.room),
    texts: () => delivered.map(job => job.operation.text) };
}
