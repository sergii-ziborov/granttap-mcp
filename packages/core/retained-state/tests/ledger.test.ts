import assert from 'node:assert/strict';
import test from 'node:test';
import type { Payload } from '../../../protocol/schema';
import { comparableMeshState, RETAINED_REFRESH_MS, RetainedStateLedger } from '../ledger';

const activity = (generatedAt: number, text = 'hello'): Payload => ({ type: 'session.activity', sessionId: 'chat-0001',
  agent: 'claude', state: 'idle', generatedAt, entries: [{ id: 'a', kind: 'final', text, createdAt: 1 }] });

test('a state already handed to the relay on this connection is not handed over again', () => {
  let now = 1_000;
  const ledger = new RetainedStateLedger(() => now);
  const first = activity(10);
  assert.equal(ledger.unchanged(first, 'phone'), false);
  ledger.remember(first, 'phone');
  assert.equal(ledger.unchanged(first, 'phone'), true);
  assert.equal(ledger.unchanged(activity(10), 'phone'), true, 'equal content counts, not the same object');
  assert.equal(ledger.unchanged(activity(11), 'phone'), false, 'a newer state goes');
  assert.equal(ledger.unchanged(activity(10, 'changed'), 'phone'), false, 'changed content goes');
  assert.equal(ledger.unchanged(first, 'all'), false, 'another audience has its own copy');
  now += RETAINED_REFRESH_MS;
  assert.equal(ledger.unchanged(first, 'phone'), true, 'an unchanged state stays held; a new connection sends it again');
});

test('the plain and the enriched copy of one Mesh generation are both recognised', () => {
  const ledger = new RetainedStateLedger(() => 0);
  const snapshot = (detail: string): Payload => ({ type: 'mesh.snapshot', sessionId: 'project-session', projectId: 'project-1',
    generatedAt: 5, project: { projectId: 'project-1', name: detail } } as unknown as Payload);
  const plain = snapshot('plain'), enriched = snapshot('enriched');
  ledger.remember(plain, 'phone');
  ledger.remember(enriched, 'phone');
  assert.equal(ledger.unchanged(plain, 'phone'), true);
  assert.equal(ledger.unchanged(enriched, 'phone'), true);
  ledger.forget();
  assert.equal(ledger.unchanged(enriched, 'phone'), false, 'a new connection starts with nothing handed over');
});

test('commands and history pages are never treated as kept state', () => {
  const ledger = new RetainedStateLedger(() => 0);
  const page = { ...activity(1), history: { requestedCursor: 'older', hasMore: false } } as Payload;
  const command = { type: 'agent.event', kind: 'status', text: 'x', createdAt: 1 } as Payload;
  for (const payload of [page, command]) {
    ledger.remember(payload, 'phone');
    assert.equal(ledger.unchanged(payload, 'phone'), false);
  }
});

let now = 0;
test('a Mesh snapshot that only changed when it was looked at is not sent again', () => {
  const ledger = new RetainedStateLedger(() => now);
  const models = (order: number[], seen: number) => order.map((n) => ({ provider: n % 2 ? 'claude' : 'codex',
    modelId: `model-${n}`, endpointId: 'mac', source: 'native', observedAt: seen }));
  const snapshot = (generatedAt: number, order: number[], used: number, extra?: string): Payload => ({
    type: 'mesh.snapshot', sessionId: 'project-session', projectId: 'project-1', generatedAt,
    project: { projectId: 'project-1', name: extra ?? 'Shop' },
    modelCatalog: [{ endpointId: 'mac', observedAt: generatedAt, models: models(order, generatedAt),
      accountUsage: [{ provider: 'claude', windows: [{ id: 'week', usedPercent: used }] }] }],
  } as unknown as Payload);
  ledger.remember(snapshot(1, [1, 2, 3], 10), 'phone');
  assert.equal(ledger.unchanged(snapshot(2, [3, 1, 2], 10), 'phone'), true,
    'new times and another model order say nothing new about the project');
  assert.equal(ledger.unchanged(snapshot(2, [3, 1, 2], 11), 'phone'), true, 'new usage waits a while');
  now = RETAINED_REFRESH_MS;
  assert.equal(ledger.unchanged(snapshot(5, [3, 1, 2], 10), 'phone'), true, 'unchanged usage never needs a resend');
  assert.equal(ledger.unchanged(snapshot(5, [3, 1, 2], 11), 'phone'), false, 'after five minutes new usage goes');
  assert.equal(ledger.unchanged(snapshot(3, [1, 2, 3, 4], 10), 'phone'), false, 'a new model is news');
  assert.equal(ledger.unchanged(snapshot(4, [1, 2, 3], 10, 'Shop 2'), 'phone'), false, 'a renamed project is news');
  now = 0;
  assert.deepEqual(comparableMeshState({ list: [3, 1], at: { observedAt: 5, keep: true }, accountUsage: [1] }),
    { list: [3, 1], at: { keep: true } }, 'only model lists are reordered');
  assert.deepEqual(comparableMeshState({ accountUsage: [{ observedAt: 1, used: 2 }] }, true), { accountUsage: [{ used: 2 }] });
});

test('a Cortex check that found the same is not sent again, and never makes the plain copy look new', () => {
  const ledger = new RetainedStateLedger(() => 0);
  const snapshot = (generatedAt: number, cortex?: object): Payload => ({ type: 'mesh.snapshot', sessionId: 'project-session',
    projectId: 'project-1', generatedAt, project: { projectId: 'project-1', name: 'Shop' },
    ...(cortex ? { cortex: [cortex] } : {}) } as unknown as Payload);
  const check = (checkedAt: number, state = 'succeeded') => ({ projectId: 'project-1', state, checkedAt });
  ledger.remember(snapshot(1), 'phone');
  ledger.remember(snapshot(1, check(1)), 'phone');
  assert.equal(ledger.unchanged(snapshot(2, check(2)), 'phone'), true, 'only the time of the check is new');
  assert.equal(ledger.unchanged(snapshot(2, check(2, 'degraded')), 'phone'), false, 'another result is news');
  for (let cycle = 3; cycle < 10; cycle += 1) {
    assert.equal(ledger.unchanged(snapshot(cycle), 'phone'), true, `the plain copy is still held in cycle ${cycle}`);
    ledger.remember(snapshot(cycle, check(cycle, `state-${cycle}`)), 'phone');
  }
});

const project = (id: string, more: object = {}): Payload => ({ type: 'mesh.snapshot', sessionId: id, projectId: id,
  generatedAt: 1, project: { projectId: id, name: 'Shop' }, ...more } as unknown as Payload);

test('new account usage goes with one Project, not with every one', () => {
  let at = 0;
  const ledger = new RetainedStateLedger(() => at);
  const withUsage = (id: string, used: number, endpointId = 'mac') => project(id, { modelCatalog: [{ endpointId, observedAt: at, models: [],
    accountUsage: [{ provider: 'claude', observedAt: at, windows: [{ id: 'week', usedPercent: used }] }] }] });
  const ids = ['a', 'b', 'c'];
  for (const id of ids) ledger.remember(withUsage(id, 10), 'phone');
  at = RETAINED_REFRESH_MS;
  const sent = ids.filter((id) => {
    const next = withUsage(id, 11);
    if (ledger.unchanged(next, 'phone')) return false;
    ledger.remember(next, 'phone');
    return true;
  });
  assert.deepEqual(sent, ['a']);
  ledger.remember(project('d'), 'phone');
  assert.equal(ledger.unchanged(withUsage('b', 11, 'other-mac'), 'phone'), false, 'another computer is another account reading');
  assert.equal(ledger.unchanged(withUsage('b', 11), 'watch'), false, 'another audience has its own');
});

test('details that move by themselves wait; what a chat or Task did goes at once', () => {
  let at = 0;
  const ledger = new RetainedStateLedger(() => at);
  const build = (seen: number, more: { ended?: number; state?: string; chats?: string[]; auth?: string; revision?: number } = {}) => project('p', {
    executions: [{ executionId: 'e', sessionId: 'chat', startedAt: 1, updatedAt: seen, activeAt: seen, ...(more.ended ? { endedAt: more.ended } : {}) }],
    tasks: [{ taskId: 't', state: more.state ?? 'working', updatedAt: seen, revision: more.revision ?? 1 }],
    mcpServers: [{ name: 'files', authStatus: more.auth ?? 'connected', sessionIds: more.chats ?? ['chat'] }] });
  ledger.remember(build(1), 'phone');
  assert.equal(ledger.unchanged(build(2, { chats: [] }), 'phone'), true, 'seen again is not news yet');
  assert.equal(ledger.unchanged(build(2, { ended: 2 }), 'phone'), false, 'an ended chat');
  assert.equal(ledger.unchanged(build(2, { state: 'completed' }), 'phone'), false, 'a finished Task');
  assert.equal(ledger.unchanged(build(2, { revision: 2 }), 'phone'), false, 'a Task that was written');
  assert.equal(ledger.unchanged(build(2, { auth: 'required' }), 'phone'), false, 'a tool server that needs a sign-in');
  at = RETAINED_REFRESH_MS;
  assert.equal(ledger.unchanged(build(1), 'phone'), true, 'nothing moved: nothing goes, however late');
  assert.equal(ledger.unchanged(build(2), 'phone'), false, 'after five minutes the details go');
});

test('the catalog of older chats is news only when one of them is', () => {
  const ledger = new RetainedStateLedger(() => 0);
  const catalog = (generatedAt: number, title: string, state = 'idle'): Payload => ({ type: 'sessions.status', machine: 'Mac', generatedAt,
    sessions: [{ sessionId: 'now', state }], history: [{ sessionId: 'now', state }, { sessionId: 'old', title }] } as unknown as Payload);
  ledger.remember(catalog(1, 'Shop'), 'phone');
  assert.equal(ledger.unchanged(catalog(2, 'Shop', 'working'), 'phone'), true, 'a current chat goes in the smaller catalog');
  assert.equal(ledger.unchanged(catalog(2, 'Shop 2'), 'phone'), false);
  ledger.forget();
  assert.equal(ledger.unchanged(catalog(2, 'Shop'), 'phone'), false, 'a new connection gets it again');
});

test('tool counts go when one of them moved', () => {
  const ledger = new RetainedStateLedger(() => 0);
  const report = (generatedAt: number, calls: number): Payload => ({ type: 'capability.usage.status', generatedAt,
    sessions: [{ sessionId: 'chat', capabilities: [{ name: 'files', calls }] }] } as unknown as Payload);
  ledger.remember(report(1, 3), 'phone');
  assert.equal(ledger.unchanged(report(2, 3), 'phone'), true);
  assert.equal(ledger.unchanged(report(2, 4), 'phone'), false);
});
