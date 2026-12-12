import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { MORE_LIMIT_AGENTS, taskActivityLimits, taskActivitySnapshot } from '../presentation';
import { rememberLatestRequest } from '../latest-requests';
import { activitySubscription } from '../subscription';
import { generateKeyPair, seal, generateTransferKey } from '../../../../../packages/core/crypto';
import type { PeerConfig } from '../../../../../packages/core/relay-client';
import type { SessionsStatus, SessionInfo } from '../../../../../packages/protocol/schema';

const session = (id: string, extra: Partial<SessionInfo> = {}): SessionInfo => ({ sessionId: id,
  agent: 'codex', state: 'working', startedAt: 1, lastActivityAt: 100, tokensSession: 0,
  tokensLastTurn: 0, title: 'Sample task', summary: 'Latest response', ...extra });
const catalog = (sessions: SessionInfo[]): SessionsStatus => ({ type: 'sessions.status',
  machine: 'QA Mac', sessions, generatedAt: 1_000_000 });

test('one card per stable task, bounded UTF-8 previews, deterministic recent ordering', () => {
  const snapshot = taskActivitySnapshot(catalog([session('a', {projectId: 'p', taskId: 't'}),
    session('b', {projectId: 'p', taskId: 't', lastActivityAt: 200}),
    session('c', {title: 'я'.repeat(500), summary: '🙂'.repeat(500), lastActivityAt: 300}),
    session('d')]), {keyId: 'opaque', previews: true});
  assert.equal(snapshot.taskCount, 3);
  assert.equal(snapshot.rows.length, 2);
  assert.equal(snapshot.rows[0]!.lastActivityAt, 300);
  assert.ok(Buffer.byteLength(snapshot.rows[0]!.title) <= 128);
  assert.ok(!snapshot.rows[0]!.preview.includes('\uFFFD'));
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) <= 2048);
  assert.equal(snapshot.generatedAt, 1_000_000);
});

test('a chat named by pasted text is shown by that text, not by the wrapper around it', () => {
  const snapshot = taskActivitySnapshot(catalog([
    session('a', {title: '<pasted_content id="2ebe"> Versemora v1.1 — genealogy', lastActivityAt: 300}),
    session('b', {title: '<pasted_content id="2e', lastActivityAt: 200}),
  ]), {keyId: 'opaque', previews: true});
  assert.deepEqual(snapshot.rows.map(row => row.title), ['Versemora v1.1 — genealogy', 'GrantTap']);
});

test('the header rings read each agent\'s tighter account window in a fixed order', () => {
  const now = 1_000_000_000;
  const usage = (provider: 'claude' | 'codex' | 'grok' | 'cursor', used: number[],
    extra: {label?: string; at?: number; resetsAt?: number} = {}) => ({provider, limitId: provider,
    ...(extra.label ? {label: extra.label} : {}), observedAt: extra.at ?? now - 60_000,
    windows: used.map((usedPercent, index) => ({id: index ? 'secondary' as const : 'primary' as const, usedPercent,
      windowMinutes: 300, resetsAt: index ? now + 3_600_000 : extra.resetsAt ?? now + 3_600_000}))});
  const limits = taskActivityLimits([usage('grok', [10], {at: now - 20 * 60_000}), usage('claude', [36.4, 80]),
    usage('claude', [99], {label: 'Fable'}), usage('codex', [70, 5], {resetsAt: now - 1}),
    usage('cursor', [0], {at: now - 25 * 3_600_000})], now);
  assert.deepEqual(limits, [{agent: 'claude', left: 20}, {agent: 'codex', left: 95}, {agent: 'grok', left: 90, held: true}]);
  const shown = taskActivitySnapshot(catalog([session('a')]), {keyId: 'opaque', previews: true, limits});
  assert.deepEqual(shown.limits, limits);
  assert.ok(Buffer.byteLength(JSON.stringify(shown)) <= 2048);
  assert.equal(taskActivitySnapshot(catalog([session('a')]), {keyId: 'opaque', previews: false, limits}).limits, undefined);
  assert.equal('limits' in taskActivitySnapshot(catalog([session('a')]), {keyId: 'opaque', previews: true, limits: []}), false);
});

test('2026-12-12: Antigravity gets its own ring in a field phones before build 385 ignore', () => {
  const now = 1_000_000_000;
  const report = (limitId: string, used: number[], label?: string) => ({provider: 'antigravity' as const, limitId,
    ...(label ? {label} : {}), observedAt: now - 60_000, windows: used.map((usedPercent, index) => ({
      id: index ? 'secondary' as const : 'primary' as const, usedPercent, windowMinutes: index ? 10_080 : 300,
      resetsAt: now + 3_600_000}))});
  const usage = [report('antigravity', [3.4, 7.1]), report('antigravity:model:claude-and-gpt-models', [90], 'Claude and GPT models'),
    {provider: 'claude' as const, limitId: 'claude', observedAt: now - 60_000,
      windows: [{id: 'primary' as const, usedPercent: 52, windowMinutes: 300, resetsAt: now + 3_600_000}]}];
  const limits = taskActivityLimits(usage, now);
  const moreLimits = taskActivityLimits(usage, now, MORE_LIMIT_AGENTS);
  assert.deepEqual(limits, [{agent: 'claude', left: 48}], 'an older phone never meets an agent it rejects');
  assert.deepEqual(moreLimits, [{agent: 'antigravity', left: 92}], 'the Gemini group, its tighter window');
  const shown = taskActivitySnapshot(catalog([session('a')]), {keyId: 'opaque', previews: true, limits, moreLimits});
  assert.deepEqual(shown.limits, limits);
  assert.deepEqual(shown.moreLimits, moreLimits);
  assert.ok(Buffer.byteLength(JSON.stringify(shown)) <= 2048);
  assert.equal('moreLimits' in taskActivitySnapshot(catalog([session('a')]), {keyId: 'opaque', previews: false, limits, moreLimits}), false);
  assert.equal('moreLimits' in taskActivitySnapshot(catalog([session('a')]), {keyId: 'opaque', previews: true, moreLimits: []}), false);
});

test('privacy mode omits computer and task text, empty catalog remains empty', () => {
  const snapshot = taskActivitySnapshot(catalog([session('a')]), {keyId: 'opaque', previews: false});
  assert.equal(snapshot.machine, 'GrantTap');
  assert.equal(snapshot.taskCount, 1);
  assert.deepEqual(snapshot.rows, []);
  assert.equal(taskActivitySnapshot(catalog([]), {keyId: 'opaque', previews: true}).taskCount, 0);
});

test('enrollment requires a known allowed phone, exact activity scope and unexpired preview key', () => {
  const machine = generateKeyPair(), phone = generateKeyPair(), stranger = generateKeyPair();
  const config: PeerConfig = {role: 'machine', room: 'qa-room', relayUrl: 'wss://example.com',
    deviceName: 'QA', senderId: 'qa', myPublicKey: machine.publicKey, mySecretKey: machine.secretKey,
    peerPublicKey: phone.publicKey};
  const body = {version: 1, kind: 'task.activity.subscription', room: config.room, activityId: 'activity',
    keyId: 'opaque', key: generateTransferKey(), expiresAt: 1_100_000, previews: true};
  const record = {activityId: body.activityId, expiresAt: body.expiresAt,
    ...seal(body, machine.publicKey, phone.secretKey)};
  assert.equal(activitySubscription(config, record, () => true, 1_000_000)?.keyId, 'opaque');
  assert.equal(activitySubscription(config, record, () => false, 1_000_000), null);
  assert.equal(activitySubscription(config, record, () => true, 1_200_000), null);
  assert.equal(activitySubscription(config, {...record, activityId: 'other'}, () => true, 1_000_000), null);
  assert.equal(activitySubscription(config, {...record, ...seal(body, machine.publicKey, stranger.secretKey)},
    () => true, 1_000_000), null);
});

// 2026-12-09: a computer's update named every untitled chat "GrantTap".
test('a chat without a title of its own reads as its folder, never as the home folder', () => {
  const base = {agent: 'claude', state: 'idle', startedAt: 1, tokensSession: 0, tokensLastTurn: 0};
  const snapshot = taskActivitySnapshot({type: 'sessions.status', machine: 'Sergii', generatedAt: 10, sessions: [
    {...base, sessionId: 'a', cwd: 'C:\\Users\\Sergii\\Documents\\GitHub\\sweeploom', lastActivityAt: 9},
    {...base, sessionId: 'b', cwd: homedir(), lastActivityAt: 8},
  ]} as never, {keyId: 'k', previews: true});
  assert.deepEqual(snapshot.rows.map(row => row.title), ['sweeploom', 'GrantTap']);
});

// 2026-12-09: the card listed a chat idle for an hour above one working now, and named chats by their first
// message while the phone's list names them by the person's latest request.
test('working Tasks come first, each chat is named by its latest request, and the card counts the working', () => {
  rememberLatestRequest('latest', 'Почини карточку на экране блокировки');
  const snapshot = taskActivitySnapshot(catalog([
    session('idle-recent', {state: 'idle', lastActivityAt: 900, title: 'Idle chat'}),
    session('latest', {state: 'working', lastActivityAt: 100, title: 'First message of the chat'}),
    session('waiting', {state: 'waiting', lastActivityAt: 500}),
    session('mesh', {state: 'working', lastActivityAt: 50, projectId: 'p', taskId: 't', title: 'Mesh Task'}),
  ]), {keyId: 'opaque', previews: true});
  assert.deepEqual(snapshot.rows.map(row => [row.title, row.state]),
    [['Почини карточку на экране блокировки', 'working'], ['Mesh Task', 'working']]);
  assert.equal(snapshot.working, 2);
  assert.equal(snapshot.taskCount, 4);
});
