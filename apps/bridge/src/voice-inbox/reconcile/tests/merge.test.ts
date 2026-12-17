import assert from 'node:assert/strict';
import test from 'node:test';
import { readRecording, type Finding } from '..';
import type { Segment } from '../../material';
import { acceptanceConversation, OWNER, policy, segment, smallTalk } from '../../extraction/tests/fixtures';

type Event = Record<string, unknown>;
const note = (events: Event[]) => `Резюме встречи.\nGRANTTAP_TASKS_V1_BEGIN\n${JSON.stringify({ version: 1, events })}\nGRANTTAP_TASKS_V1_END`;
const read = (text: string | null, transcript: Segment[] | null) =>
  readRecording({ note: text, transcript, transcriptComplete: true }, policy);
const brief = (list: Finding[]) => list.map(item => ({ kind: item.kind, agent: item.agentKey, sources: item.sources,
  issues: item.issues }));

const acceptanceEvents: Event[] = [
  { id: 'e1', kind: 'new', quote: 'Клод, для Крабрикса подготовь план лаборатории по потокам', agent: 'Клод',
    project: 'Крабрикс', request: 'Подготовить план лаборатории по потокам', constraints: ['Файлы не менять'] },
  { id: 'e2', kind: 'amend', quote: 'Нет, план всё-таки Кодексу', agent: 'Кодексу', ref: 'e1' },
  { id: 'e3', kind: 'new', quote: 'А Клод пусть проверит план после него', agent: 'Клод', request: 'Проверить план',
    after: ['e1'] },
];

test('with template and transcript the two agree: one request, its handover, one dependent review', () => {
  const reading = read(note(acceptanceEvents), acceptanceConversation());
  assert.equal(reading.mode, 'full');
  assert.deepEqual(brief(reading.findings), [
    { kind: 'new', agent: 'claude', sources: ['template', 'transcript'], issues: [] },
    { kind: 'amend', agent: 'codex', sources: ['template', 'transcript'], issues: [] },
    { kind: 'new', agent: 'claude', sources: ['template', 'transcript'], issues: [] },
    { kind: 'new', agent: 'gpt', sources: ['transcript'], issues: ['missed_by_template'] },
  ]);
  const [first, handover, review] = reading.findings;
  assert.equal(first!.request, 'Подготовить план лаборатории по потокам');
  assert.equal(first!.spokenProject, 'Крабрикс');
  assert.deepEqual([handover!.ref, review!.after], [first!.key, [first!.key]]);
  assert.equal(first!.quote, 'Клод, для Крабрикса подготовь план лаборатории по потокам, файлы не меняй.');
  assert.deepEqual(first!.constraints.map(item => item.tag), ['no_edit']);
  assert.equal(first!.timeExact, true);
});

test('a cancel the template left out is still found in the transcript', () => {
  const transcript = [segment('Клод, напиши тесты. Нет, пока ничего не делай.')];
  const reading = read(note([{ id: 'e1', kind: 'new', quote: 'Клод, напиши тесты', agent: 'Клод', request: 'Написать тесты' }]),
    transcript);
  assert.deepEqual(reading.findings.map(item => [item.kind, item.ref]), [['new', null], ['cancel', reading.findings[0]!.key]]);
  assert.deepEqual(reading.findings[1]!.issues, ['missed_by_template']);
});

test('a request the template invented is blocked; one nobody addressed is held for review', () => {
  const transcript = [segment('Обсудили бюджет. Удалить старые ветки придётся когда-нибудь.')];
  const reading = read(note([
    { id: 'e1', kind: 'new', quote: 'Клод, удали все ветки', agent: 'Клод', request: 'Удалить все ветки' },
    { id: 'e2', kind: 'new', quote: 'Удалить старые ветки придётся когда-нибудь', agent: 'Клод', request: 'Удалить ветки' },
  ]), transcript);
  assert.deepEqual(brief(reading.findings), [
    { kind: 'new', agent: 'claude', sources: ['template'], issues: ['not_heard_in_transcript'] },
    { kind: 'new', agent: 'claude', sources: ['template'], issues: ['quote_not_found'] },
  ]);
});

test('a restriction the summary dropped comes back from the words that were said', () => {
  const transcript = [segment('Кодекс, продолжи задачу OSV, без пуша.')];
  const reading = read(note([{ id: 'e1', kind: 'continue', quote: 'Кодекс, продолжи задачу OSV', agent: 'Кодекс',
    request: 'Продолжить задачу OSV' }]), transcript);
  assert.deepEqual(reading.findings[0]!.constraints.map(item => [item.tag, item.text]), [['no_push', 'без пуша']]);
  assert.deepEqual(reading.findings[0]!.issues, ['constraint_restored']);
});

test('a broken, doubled or absent block falls back to the transcript and runs nothing from the note', () => {
  const transcript = [segment('Кодекс, проверь логи.')];
  for (const text of ['Резюме без блока.', note([]).replace('"events":[]', '"events":[}'),
    `${note([])}\n${note([])}`, null]) {
    const reading = read(text, transcript);
    assert.equal(reading.mode, 'transcript');
    assert.deepEqual(brief(reading.findings), [{ kind: 'new', agent: 'codex', sources: ['transcript'], issues: [] }]);
  }
  assert.equal(read('Резюме без блока.', transcript).blockError, 'missing');
});

test('an empty event list proves nothing: the scan still reads every segment', () => {
  const reading = read(note([]), [...smallTalk(40), segment('Клод, проверь логи сборки.', OWNER, 900)]);
  assert.deepEqual(brief(reading.findings), [{ kind: 'new', agent: 'claude', sources: ['transcript'],
    issues: ['missed_by_template'] }]);
});

test('without a transcript the note alone gives unverified drafts for the manual section', () => {
  const reading = read(note(acceptanceEvents.slice(0, 1)), null);
  assert.equal(reading.mode, 'note');
  assert.deepEqual(brief(reading.findings), [{ kind: 'new', agent: 'claude', sources: ['template'], issues: ['unverified_note'] }]);
  assert.equal(reading.findings[0]!.speaker, 'unlabeled');
  assert.equal(reading.findings[0]!.timeExact, false);
  assert.deepEqual(read(null, null), { mode: 'none', findings: [], ownerHeard: false });
});

test('references the template got wrong, or that point nowhere, are flagged', () => {
  const reading = read(note([...acceptanceEvents.slice(0, 2).map(event => event.id === 'e2' ? { ...event, ref: 'e9' } : event)]),
    acceptanceConversation().slice(0, 5));
  assert.deepEqual(reading.findings[1]!.issues, ['ref_conflict']);
  assert.equal(reading.findings[1]!.ref, reading.findings[0]!.key, 'the transcript reference is kept');
});
