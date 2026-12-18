import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareRecording } from '../..';
import { editDraft, ingestDrafts, rerouteDrafts } from '..';
import { acceptanceConversation } from '../../extraction/tests/fixtures';
import { connected, ids, settings } from './fixture';

const T = 1_765_000_000_000;
const withoutProjects = { ...settings, routing: { ...settings.routing, projects: [] } };

/** Cards read before the owner's device sent its Projects, as on the first pass after connecting. */
function readEarly() {
  const state = connected();
  const fold = prepareRecording({ note: null, transcript: acceptanceConversation(), transcriptComplete: true }, withoutProjects).fold;
  ingestDrafts(state, { fileId: 'rec-1', fold, now: T, newId: ids });
  return state;
}

test('cards read before the Projects arrived are routed again once they do', () => {
  const state = readEarly();
  assert.deepEqual(state.drafts.map(draft => [draft.state, draft.route.projectId]),
    [['needs_selection', undefined], ['needs_selection', undefined]]);
  const before = state.drafts.map(draft => ({ revision: draft.revision, digest: draft.payloadDigest }));
  const changed = rerouteDrafts(state, settings.routing, T + 1);
  assert.deepEqual(changed, state.drafts.map(draft => draft.id));
  assert.deepEqual(state.drafts.map(draft => [draft.state, draft.route.projectId]),
    [['ready', 'p_crabrix'], ['waiting', 'p_crabrix']], 'the later step takes its prerequisite\'s Project');
  state.drafts.forEach((draft, index) => {
    assert.equal(draft.revision, before[index]!.revision + 1, 'a screen showing the old route gets a conflict');
    assert.notEqual(draft.payloadDigest, before[index]!.digest);
    assert.equal(draft.updatedAt, T + 1);
  });
  assert.deepEqual(rerouteDrafts(state, settings.routing, T + 2), [], 'the same settings change nothing');
});

test('a card the owner changed by hand, decided or postponed keeps what they chose', () => {
  const state = readEarly();
  const [first, second] = state.drafts as [typeof state.drafts[number], typeof state.drafts[number]];
  const edited = editDraft(state, { commandId: 'cmd-edit-0001', draftId: first.id, expectedRevision: first.revision,
    epoch: 'e1', peer: 'phone', changes: { projectId: 'p_sweep' } }, T + 1);
  assert.equal(edited.outcome, 'accepted');
  const kept = { ...first, editedFields: [...first.editedFields] };
  Object.assign(second, { state: 'later' });
  rerouteDrafts(state, settings.routing, T + 2);
  assert.deepEqual(state.drafts[0], kept, 'a card edited by hand is not routed again');
  assert.equal(second.state, 'later', 'a postponed card stays postponed');
  assert.equal(second.route.projectId, 'p_sweep', 'a later step follows the Project the owner chose');
  Object.assign(second, { state: 'rejected', route: {} });
  assert.deepEqual(rerouteDrafts(state, settings.routing, T + 3), [], 'a decided card is never routed again');
});
