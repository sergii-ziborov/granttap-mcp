import assert from 'node:assert/strict';
import test from 'node:test';
import { Payload, VoiceCard, VoiceInboxChanged, VoiceInboxDecide, VoiceInboxDetail, VoiceInboxEdit, VoiceInboxList,
  VoiceInboxResult, VoiceSourceStatus } from '../../schema';

const digest = 'a'.repeat(64);
const card = { id: 'vd_0123456789abcdef', fileId: 'file', revision: 2, group: 'g1', kind: 'new', state: 'ready',
  provider: 'codex', projectId: 'p_fixture', text: 'Подготовь план.\nОграничения: файлы не меняй', constraints: ['no_edit'],
  after: [], reasons: [], payloadDigest: digest, sourceStatus: 'current', updatedAt: 5,
  evidence: [{ role: 'request', quote: 'Fixture quote.', startMs: 120_000, timeExact: true }] };

test('requests are strict and every change names the revision, epoch and digest the screen showed', () => {
  assert.equal(Payload.parse({ type: 'voice.inbox.list', requestId: 'r', createdAt: 1 }).type, 'voice.inbox.list',
    'the messages parse on the wire, so an unanswered request is ignored like any other');
  assert.equal(VoiceInboxList.parse({ type: 'voice.inbox.list', requestId: 'r', createdAt: 1 }).type, 'voice.inbox.list');
  assert.equal(VoiceInboxList.safeParse({ type: 'voice.inbox.list', requestId: 'r', createdAt: 1, root: '/x' }).success, false);
  assert.equal(VoiceInboxList.parse({ type: 'voice.inbox.list', requestId: 'r', createdAt: 1, since: 5, limit: 5 }).limit, 5,
    'a device that has the cards asks for what changed since its marker');
  for (const limit of [0, 41, 2.5]) {
    assert.equal(VoiceInboxList.safeParse({ type: 'voice.inbox.list', requestId: 'r', createdAt: 1, since: 5, limit }).success, false);
  }
  assert.equal(VoiceInboxDetail.safeParse({ type: 'voice.inbox.detail', requestId: 'r', draftId: 'vd_0123456789abcdef',
    createdAt: 1 }).success, true);
  const decide = { type: 'voice.inbox.decide', requestId: 'r', commandId: 'cmd-00000001', draftId: 'vd_0123456789abcdef',
    expectedRevision: 2, epoch: 'e1', payloadDigest: digest, action: 'run', createdAt: 1 };
  assert.equal(VoiceInboxDecide.parse(decide).action, 'run');
  for (const broken of [{ action: 'send' }, { commandId: 'short' }, { payloadDigest: 'abc' }, { expectedRevision: 0 }]) {
    assert.equal(VoiceInboxDecide.safeParse({ ...decide, ...broken }).success, false, JSON.stringify(broken));
  }
  const { payloadDigest: _digest, action: _action, ...base } = decide;
  const edit = { ...base, type: 'voice.inbox.edit', changes: { text: 'Новый текст.', provider: 'claude' } };
  assert.equal(VoiceInboxEdit.parse(edit).changes.provider, 'claude');
  assert.equal(VoiceInboxEdit.safeParse({ ...edit, changes: {} }).success, false, 'an edit changes something');
  assert.equal(VoiceInboxEdit.safeParse({ ...edit, changes: { provider: 'gemini' } }).success, false);
  assert.equal(VoiceInboxEdit.safeParse({ ...edit, changes: { policy: 'auto' } }).success, false, 'voice never edits policy');
  assert.equal(VoiceInboxEdit.safeParse({ ...edit, changes: { computerId: 'mbp', model: null, effort: 'max' } }).success, true);
});

test('a card carries the exact outgoing text and its evidence, bounded', () => {
  assert.equal(VoiceCard.parse(card).text, card.text);
  assert.equal(VoiceCard.safeParse({ ...card, state: 'dispatched' }).success, false);
  assert.equal(VoiceCard.safeParse({ ...card, id: 'draft-1' }).success, false);
  assert.equal(VoiceCard.safeParse({ ...card, evidence: Array(21).fill(card.evidence[0]) }).success, false);
  assert.equal(VoiceCard.safeParse({ ...card, transcript: 'whole meeting' }).success, false, 'no meeting text beyond quotes');
  const routed = { ...card, computerId: 'mac-studio', model: 'claude-opus-5-5[1m]', effort: 'high' };
  assert.equal(VoiceCard.parse(routed).model, 'claude-opus-5-5[1m]');
  assert.equal(VoiceCard.safeParse({ ...routed, model: 'opus; rm -rf' }).success, false, 'a model is an id, not text');
  assert.equal(VoiceCard.safeParse({ ...routed, effort: 'extreme' }).success, false);
});

test('results answer one request, cannot repeat a card and stay within one relay frame', () => {
  const result = { type: 'voice.inbox.result', requestId: 'r', phase: 'completed', epoch: 'e1', cards: [card], createdAt: 2 };
  assert.equal(VoiceInboxResult.parse(result).cards.length, 1);
  assert.equal(VoiceInboxResult.safeParse({ ...result, cards: [card, card] }).success, false);
  const decided = { ...result, decision: { outcome: 'accepted', draftId: card.id, revision: 2, operationId: `vo_${'b'.repeat(32)}` } };
  assert.equal(VoiceInboxResult.parse(decided).decision?.outcome, 'accepted');
  const conflict = { ...result, decision: { outcome: 'conflict', draftId: card.id, revision: 3, conflict: 'revision' } };
  const answer = VoiceInboxResult.parse(conflict).decision;
  assert.equal(answer?.outcome === 'conflict' && answer.conflict, 'revision');
  const huge = { ...card, text: 'x'.repeat(30_000) };
  const many = ['0', '1', '2'].map(n => ({ ...huge, id: `vd_${n.repeat(16)}` }));
  assert.equal(VoiceInboxResult.safeParse({ ...result, cards: many }).success, false);
});

test('change notices and source status carry no meeting text', () => {
  assert.equal(VoiceInboxChanged.parse({ type: 'voice.inbox.changed', epoch: 'e1', changedIds: [card.id], createdAt: 3 })
    .changedIds.length, 1);
  assert.equal(VoiceInboxChanged.safeParse({ type: 'voice.inbox.changed', epoch: 'e1', changedIds: [], createdAt: 3,
    text: 'x' }).success, false);
  const status = { type: 'voice.source.status', source: 'plaud', status: 'backoff', until: 9, lastSuccessAt: 4, waiting: 2,
    pending: 3, createdAt: 5 };
  assert.equal(VoiceSourceStatus.parse(status).status, 'backoff');
  assert.equal(VoiceSourceStatus.safeParse({ ...status, status: 'connected' }).success, false);
  assert.equal(VoiceSourceStatus.safeParse({ ...status, token: 'secret' }).success, false);
});
