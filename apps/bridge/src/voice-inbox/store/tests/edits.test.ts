import assert from 'node:assert/strict';
import test from 'node:test';
import { decide, editDraft, ingestDrafts, type EditCommand } from '..';
import { OWNER, segment } from '../../extraction/tests/fixtures';
import { connected, ids, operations, routed } from './fixture';

const T = 1_765_000_000_000;
const conversation = (text: string) => [segment(text, OWNER, 60)];

function inbox(text: string) {
  const state = connected();
  ingestDrafts(state, { fileId: 'rec-1', fold: routed(conversation(text)), now: T, newId: ids });
  return state;
}

const edit = (state: ReturnType<typeof connected>, changes: EditCommand['changes'], extra: Partial<EditCommand> = {}) => {
  const draft = state.drafts[0]!;
  return editDraft(state, { commandId: 'edit-phone-01', draftId: draft.id, expectedRevision: draft.revision, epoch: 'e1',
    peer: 'phone', changes, ...extra }, T + 10);
};

test('choosing the agent a card could not resolve makes it runnable under a new revision and digest', () => {
  const state = inbox('GPT, проверь README для Крабрикса.');
  const before = { ...state.drafts[0]!, route: { ...state.drafts[0]!.route } };
  assert.equal(before.state, 'needs_selection');
  assert.ok(before.reasons.includes('agent_unresolved'));
  const answer = edit(state, { provider: 'codex' });
  assert.deepEqual(answer, { outcome: 'accepted', draftId: before.id, revision: before.revision + 1 });
  const after = state.drafts[0]!;
  assert.deepEqual([after.state, after.route.provider, after.route.agentVia], ['ready', 'codex', 'explicit']);
  assert.notEqual(after.payloadDigest, before.payloadDigest);
  assert.deepEqual(after.editedFields, ['provider']);
  const stale = decide(state, { commandId: 'cmd-stale-001', draftId: before.id, expectedRevision: before.revision, epoch: 'e1',
    payloadDigest: before.payloadDigest, action: 'run', peer: 'watch' }, T + 11, operations);
  assert.equal(stale.outcome === 'conflict' && stale.conflict, 'revision', 'a screen from before the edit cannot run it');
  assert.equal(state.outbox.length, 0);
});

test('an edited text survives a re-read of the recording, which only flags that the source changed', () => {
  const state = inbox('Клод, обнови README для Крабрикса.');
  assert.equal(edit(state, { text: 'Обнови README, раздел установки.' }).outcome, 'accepted');
  ingestDrafts(state, { fileId: 'rec-1', fold: routed(conversation('Клод, обнови README и CHANGELOG для Крабрикса.')),
    now: T + 20, newId: ids });
  const draft = state.drafts[0]!;
  assert.equal(draft.text, 'Обнови README, раздел установки.');
  assert.ok(draft.reasons.includes('source_changed'));
  assert.equal(draft.state, 'needs_review');
});

test('confirming takes review reasons as the person\'s own; a summary-only claim also needs its text rewritten', () => {
  const review = inbox('Клод, обнови README для Крабрикса, токен sk-live-0123456789abcdefghijklmnop.');
  assert.deepEqual([review.drafts[0]!.state, review.drafts[0]!.reasons], ['needs_review', ['secret_redacted']]);
  assert.equal(edit(review, { confirmed: true }).outcome, 'accepted');
  assert.deepEqual([review.drafts[0]!.state, review.drafts[0]!.reasons], ['ready', []]);

  const choice = inbox('GPT, проверь README для Крабрикса.');
  edit(choice, { confirmed: true });
  assert.equal(choice.drafts[0]!.state, 'needs_selection', 'confirming does not pick an agent');

  const blocked = connected();
  ingestDrafts(blocked, { fileId: 'rec-2', now: T, newId: ids, fold: routed(null as never, [
    'Итог.', 'GRANTTAP_TASKS_V1_BEGIN',
    JSON.stringify({ version: 1, events: [{ id: 'e1', kind: 'new', agent: 'Claude', request: 'Проверь план',
      quote: 'Клод, проверь', project: 'Crabrix' }] }), 'GRANTTAP_TASKS_V1_END'].join('\n')) });
  assert.equal(blocked.drafts[0]!.state, 'blocked');
  edit(blocked, { confirmed: true });
  assert.equal(blocked.drafts[0]!.state, 'blocked', 'confirming alone does not vouch for a claim nobody heard');
  edit(blocked, { confirmed: true, text: 'Проверь план.' }, { commandId: 'edit-note-002', expectedRevision: 2 });
  assert.deepEqual([blocked.drafts[0]!.state, blocked.drafts[0]!.reasons], ['ready', []],
    'a summary-only claim the person rewrote and confirmed is theirs');

  const contradicted = connected();
  ingestDrafts(contradicted, { fileId: 'rec-3', now: T, newId: ids, fold: routed(conversation('Посмотрим цифры.'), [
    'Итог.', 'GRANTTAP_TASKS_V1_BEGIN',
    JSON.stringify({ version: 1, events: [{ id: 'e1', kind: 'new', agent: 'Claude', request: 'Проверь план',
      quote: 'Клод, проверь план', project: 'Crabrix' }] }), 'GRANTTAP_TASKS_V1_END'].join('\n')) });
  assert.ok(contradicted.drafts[0]!.reasons.includes('quote_not_found'));
  edit(contradicted, { confirmed: true, text: 'Проверь план.' });
  assert.equal(contradicted.drafts[0]!.state, 'blocked', 'a quote the transcript does not contain stays blocked');
});

test('edits are compare-and-swap commands: stale, foreign, settled and reused ones are refused', () => {
  const state = inbox('Клод, обнови README для Крабрикса.');
  const conflict = (answer: ReturnType<typeof edit>) => answer.outcome === 'conflict' ? answer.conflict : 'accepted';
  assert.equal(conflict(edit(state, { text: 'x' }, { commandId: 'edit-stale-01', expectedRevision: 9 })), 'revision');
  assert.equal(conflict(edit(state, { text: 'x' }, { commandId: 'edit-epoch-01', epoch: 'e0' })), 'epoch');
  assert.equal(conflict(edit(state, { text: 'x' }, { commandId: 'edit-ghost-01', draftId: 'vd_ffffffffffffffff' })), 'unknown_draft');
  const first = edit(state, { text: 'Обнови README.' });
  assert.deepEqual(edit(state, { text: 'Обнови README.' }, { expectedRevision: 1 }), first, 'a retried command answers the same');
  assert.equal(conflict(edit(state, { text: 'Другое.' }, { expectedRevision: 1 })), 'command_reused');
  const draft = state.drafts[0]!;
  decide(state, { commandId: 'cmd-run-0001', draftId: draft.id, expectedRevision: draft.revision, epoch: 'e1',
    payloadDigest: draft.payloadDigest, action: 'run', peer: 'phone' }, T + 30, operations);
  assert.equal(conflict(edit(state, { text: 'Поздно.' }, { commandId: 'edit-late-01' })), 'already_decided');
  state.source!.enabled = false;
  assert.equal(conflict(edit(state, { text: 'x' }, { commandId: 'edit-off-001' })), 'disabled');
});

test('choosing the computer, model and effort on a card clears what they left open and changes the digest', () => {
  const state = inbox('Клод, обнови README для Крабрикса.');
  const draft = state.drafts[0]!;
  draft.reasons = ['computer_ambiguous', 'model_unavailable', 'effort_unavailable'];
  draft.route = { ...draft.route, computerCandidates: ['mac-studio', 'mbp'] };
  const before = draft.payloadDigest;
  assert.equal(edit(state, { computerId: 'mbp', model: 'claude-sonnet-5-5', effort: 'high' }).outcome, 'accepted');
  const after = state.drafts[0]!;
  assert.deepEqual([after.route.computerId, after.route.computerVia, after.route.computerCandidates, after.route.model,
    after.route.effort, after.reasons, after.state], ['mbp', 'explicit', undefined, 'claude-sonnet-5-5', 'high', [], 'ready']);
  assert.notEqual(after.payloadDigest, before);
  assert.equal(edit(state, { model: null, effort: null }, { commandId: 'edit-phone-02' }).outcome, 'accepted');
  assert.deepEqual([state.drafts[0]!.route.model, state.drafts[0]!.route.effort], [undefined, undefined], 'null clears them');
});
