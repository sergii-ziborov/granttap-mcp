import assert from 'node:assert/strict';
import test from 'node:test';
import { claimDispatch, decide, ingestDrafts, recoverOutbox, settleDispatch, type DecideCommand } from '..';
import { acceptanceConversation, OWNER, segment } from '../../extraction/tests/fixtures';
import { connected, ids, operations, routed } from './fixture';

const T = 1_765_000_000_000;
const run = (state: ReturnType<typeof connected>, draftId: string, extra: Partial<DecideCommand> = {}) => {
  const draft = state.drafts.find(item => item.id === draftId);
  return decide(state, { commandId: 'cmd-watch-0001', draftId, expectedRevision: draft?.revision ?? 1, epoch: 'e1',
    payloadDigest: draft?.payloadDigest ?? '0'.repeat(64), action: 'run', peer: 'watch', ...extra }, T, operations);
};

test('reading the same recording again keeps the same cards, ids and revisions', () => {
  const state = connected();
  ingestDrafts(state, { fileId: 'rec-1', fold: routed(acceptanceConversation()), now: T, newId: ids });
  const first = state.drafts.map(draft => [draft.id, draft.revision, draft.state]);
  assert.deepEqual(first.map(item => item[2]), ['ready', 'waiting']);
  assert.equal(state.drafts[0]!.text, 'для Крабрикса подготовь план лаборатории по потокам, файлы не меняй.\nОграничения: файлы не меняй');
  assert.deepEqual(state.drafts[1]!.after, [state.drafts[0]!.id]);
  const again = ingestDrafts(state, { fileId: 'rec-1', fold: routed(acceptanceConversation()), now: T + 1, newId: ids });
  assert.deepEqual(again, { created: 0, updated: 0, missing: 0 });
  assert.deepEqual(state.drafts.map(draft => [draft.id, draft.revision, draft.state]), first);
});

test('a regenerated transcript with new segment ids and shifted times still matches the cards it had', () => {
  const state = connected();
  ingestDrafts(state, { fileId: 'rec-1', fold: routed(acceptanceConversation()), now: T, newId: ids });
  const before = state.drafts.map(draft => draft.id);
  const shifted = acceptanceConversation().map(item => ({ ...item, id: `v2_${item.id}`,
    ...(item.startMs === undefined ? {} : { startMs: item.startMs + 3_000 }) }));
  assert.deepEqual(ingestDrafts(state, { fileId: 'rec-1', fold: routed(shifted), now: T + 1, newId: ids }).created, 0);
  assert.deepEqual(state.drafts.map(draft => draft.id), before);
});

test('one Run is one operation: a repeated command answers the same, a second device gets a conflict', () => {
  const state = connected();
  ingestDrafts(state, { fileId: 'rec-1', fold: routed(acceptanceConversation()), now: T, newId: ids });
  const plan = state.drafts[0]!.id;
  const accepted = run(state, plan);
  assert.equal(accepted.outcome, 'accepted');
  assert.deepEqual(run(state, plan), accepted, 'the same command after a timeout gets the same answer');
  const mac = run(state, plan, { commandId: 'cmd-mac-00001', peer: 'mac' });
  assert.deepEqual([mac.outcome, mac.outcome === 'conflict' && mac.conflict], ['conflict', 'already_decided']);
  const reused = run(state, plan, { action: 'reject' });
  assert.deepEqual(reused.outcome === 'conflict' && reused.conflict, 'command_reused');
  assert.equal(state.outbox.length, 1);
  ingestDrafts(state, { fileId: 'rec-1', fold: routed(acceptanceConversation()), now: T + 5, newId: ids });
  assert.equal(state.outbox.length, 1, 'a re-read never makes a second operation');
  assert.equal(state.drafts[0]!.state, 'approved');
});

test('a stale revision, another epoch, a changed payload or a waiting step is refused without an operation', () => {
  const state = connected();
  ingestDrafts(state, { fileId: 'rec-1', fold: routed(acceptanceConversation()), now: T, newId: ids });
  const [plan, review] = state.drafts;
  const conflict = (result: ReturnType<typeof run>) => result.outcome === 'conflict' ? result.conflict : 'accepted';
  assert.equal(conflict(run(state, plan!.id, { commandId: 'cmd-a-000001', expectedRevision: plan!.revision + 1 })), 'revision');
  assert.equal(conflict(run(state, plan!.id, { commandId: 'cmd-a-000002', epoch: 'e0' })), 'epoch');
  assert.equal(conflict(run(state, plan!.id, { commandId: 'cmd-a-000003', payloadDigest: '0'.repeat(64) })), 'payload');
  assert.equal(conflict(run(state, review!.id, { commandId: 'cmd-a-000004' })), 'waiting_for_dependency');
  assert.equal(conflict(run(state, 'vd_ffffffffffffffff', { commandId: 'cmd-a-000005' })), 'unknown_draft');
  assert.equal(state.outbox.length, 0);
});

test('a withdrawal found on a later read cancels a reserved operation; after sending it only flags the card', () => {
  const state = connected();
  ingestDrafts(state, { fileId: 'rec-1', fold: routed([segment('Кодекс, обнови README для Crabrix.', OWNER, 10)]), now: T, newId: ids });
  run(state, state.drafts[0]!.id);
  ingestDrafts(state, { fileId: 'rec-1', now: T + 1, newId: ids,
    fold: routed([segment('Кодекс, обнови README для Crabrix. Нет, ничего не делай.', OWNER, 10)]) });
  assert.deepEqual([state.drafts[0]!.state, state.outbox[0]!.status], ['cancelled', 'cancelled']);
  assert.ok(state.drafts[0]!.reasons.includes('withdrawn_in_source'));
});

test('edits by hand survive a re-read, a request gone from the source is flagged, a rejected one never returns', () => {
  const state = connected();
  const two = [segment('Кодекс, обнови README для Crabrix.', OWNER, 10), segment('Клод, проверь тесты для Crabrix.', OWNER, 60)];
  ingestDrafts(state, { fileId: 'rec-1', fold: routed(two), now: T, newId: ids });
  Object.assign(state.drafts[0]!, { text: 'Обнови README, раздел установки.', editedFields: ['text'] });
  decide(state, { commandId: 'cmd-reject-01', draftId: state.drafts[1]!.id, expectedRevision: 1, epoch: 'e1',
    payloadDigest: state.drafts[1]!.payloadDigest, action: 'reject', peer: 'phone' }, T, operations);
  ingestDrafts(state, { fileId: 'rec-1', fold: routed([segment('Клод, проверь тесты для Crabrix.', OWNER, 60)]), now: T + 1, newId: ids });
  assert.deepEqual(state.drafts.map(draft => [draft.text.slice(0, 13), draft.state, draft.sourceStatus]),
    [['Обнови README', 'needs_review', 'missing'], ['проверь тесты', 'rejected', 'current']]);
  assert.equal(state.drafts.length, 2);
});

test('an operation that may have left before a crash becomes unknown and is never sent again by itself', () => {
  const state = connected();
  ingestDrafts(state, { fileId: 'rec-1', fold: routed([segment('Кодекс, обнови README для Crabrix.', OWNER, 10)]), now: T, newId: ids });
  const accepted = run(state, state.drafts[0]!.id);
  const operationId = accepted.outcome === 'accepted' ? accepted.operationId! : '';
  assert.equal(claimDispatch(state, operationId, T)?.status, 'dispatching');
  assert.equal(claimDispatch(state, operationId, T), null, 'claimed once');
  assert.equal(recoverOutbox(state, T + 1), 1);
  assert.deepEqual([state.outbox[0]!.status, state.drafts[0]!.state], ['unknown', 'unknown']);
  assert.equal(claimDispatch(state, operationId, T + 2), null, 'no blind retry');
});

test('a delivered operation is sent; a refused one returns the card for a new decision', () => {
  const state = connected();
  ingestDrafts(state, { fileId: 'rec-1', now: T, newId: ids, fold: routed([segment('Кодекс, обнови README для Crabrix.', OWNER, 10),
    segment('Клод, проверь тесты для Crabrix.', OWNER, 60)]) });
  const [first, second] = state.drafts.map(draft => run(state, draft.id, { commandId: `cmd-${draft.id}` }));
  const opOf = (result: typeof first) => result!.outcome === 'accepted' ? result!.operationId! : '';
  claimDispatch(state, opOf(first), T); claimDispatch(state, opOf(second), T);
  settleDispatch(state, opOf(first), { status: 'sent', messageId: 'msg-1' }, T + 1);
  settleDispatch(state, opOf(second), { status: 'failed', code: 'agent_disabled', retryable: false }, T + 1);
  assert.deepEqual(state.drafts.map(draft => [draft.state, draft.reasons]), [['sent', []], ['needs_review', ['delivery_failed']]]);
  assert.deepEqual(state.outbox.map(entry => entry.status), ['sent', 'failed']);
});
