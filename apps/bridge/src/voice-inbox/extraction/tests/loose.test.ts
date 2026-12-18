import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareRecording, type Segment } from '../..';
import { scanTranscript } from '../scan';
import { settings } from '../../store/tests/fixture';
import { OWNER, policy, segment } from './fixtures';

/** Synthetic lines in the free style people use after the start phrase; no real recording. */
const loose = (...lines: Segment[]) => scanTranscript(lines, policy, { loose: true });
const brief = (lines: Segment[]) => loose(...lines).map(item => [item.kind, item.agentKey, item.issues, item.after]);

const spokenFreely = () => [segment('Это запись для агента Клода.', OWNER, 1), segment('Давай ты перепроверишь, например,', OWNER, 5),
  segment('и для Крабрикса обнови README. Что-то такое сделай.', OWNER, 9)];

test('after the start phrase an agent named anywhere takes the commands that follow, and a broken line is joined', () => {
  const found = loose(...spokenFreely());
  assert.deepEqual(found.map(item => [item.kind, item.agentKey, item.spokenAgent, item.issues]),
    [['new', 'claude', 'Клода', ['loose_wording']]]);
  assert.equal(found[0]!.request, 'Давай ты перепроверишь, например, и для Крабрикса обнови README. Что-то такое сделай.');
  assert.equal(found[0]!.segmentIds.length, 2);
  const restricted = loose(segment('Это для агента Клода.', OWNER, 1), segment('Давай ты перепроверишь, например,', OWNER, 5),
    segment('и для Крабрикса обнови README, файлы не меняй.', OWNER, 9));
  assert.deepEqual([restricted[0]!.request, restricted[0]!.constraints.map(item => item.tag)],
    ['Давай ты перепроверишь, например, и для Крабрикса обнови README, файлы не меняй.', ['no_edit']],
    'a restriction in the line that goes on keeps the line too');
});

test('an infinitive is a command, but not a purpose, a wish already past, a negation or a refusal', () => {
  const found = loose(segment('Привет, Клауд! Это проба, чтобы проверить, как работает Клод.', OWNER, 1),
    segment('Для моего приложения отправить отчёт и сгенерировать картинку с котиком.', OWNER, 8));
  assert.deepEqual(found.map(item => [item.agentKey, item.request]),
    [['claude', 'Для моего приложения отправить отчёт и сгенерировать картинку с котиком.']]);
  for (const said of ['Я хотел обновить README.', 'Файлы не менять.', 'Не надо ничего менять.', 'Чтобы проверить сборку.',
    'Опять память кончилась.', 'Хорошо, а что по срокам?']) {
    assert.deepEqual(loose(segment(said)), [], said);
  }
  assert.equal(loose(segment('Чтобы не ломать сборку, обновить зависимости.')).length, 1, 'the purpose stays in its clause');
});

test('a question about what to do and a bare "давай" are said around a task, not part of it', () => {
  const found = loose(segment('Короче, это для агента Клода. Что нужно сделать? Нужно в Крабриксе обновить README. Давай.', OWNER, 1));
  assert.deepEqual(found.map(item => [item.agentKey, item.request]), [['claude', 'Нужно в Крабриксе обновить README.']]);
  const addressed = loose(segment('Клод, обнови README. Ну что, давай. Файлы не меняй.', OWNER, 1));
  assert.deepEqual(addressed.map(item => [item.request, item.constraints.map(constraint => constraint.tag)]),
    [['обнови README.', ['no_edit']]], 'the aside neither joins the request nor ends it');
  assert.equal(scanTranscript([segment('Кодекс, обнови README. Давай, спасибо!')], policy)[0]!.request, 'обнови README.',
    'the same holds without the start phrase');
  for (const said of ['Что нужно сделать?', 'Что будем делать дальше?', 'Давай.', 'Ну всё, поехали.']) {
    assert.deepEqual(loose(segment(said)), [], said);
  }
  assert.deepEqual(loose(segment('Это для Клода. Как ускорить сборку?')).map(item => item.request), ['Как ускорить сборку?'],
    'a question that names the work is still a task');
});

test('the agent carries over only in the same voice; with none named the card waits for one', () => {
  assert.deepEqual(brief([segment('Обнови README для Крабрикса.')]), [['new', null, ['loose_wording'], []]]);
  assert.deepEqual(brief([segment('Это для Кодекса.', 'Speaker 2', 1), segment('Обнови README.', OWNER, 5)]),
    [['new', null, ['loose_wording'], []]]);
  assert.deepEqual(brief([segment('Кодекс, обнови README.', OWNER, 1), segment('Потом добавь тесты.', OWNER, 30)]),
    [['new', 'codex', [], []], ['new', 'codex', ['loose_wording'], [0]]], 'a strict address names the agent too');
  assert.deepEqual(brief([segment('Это всё для ГрантТапа.', OWNER, 1), segment('Обнови README.', OWNER, 5)]),
    [['new', null, ['loose_wording'], []]], 'GrantTap itself is no agent to carry over');
});

test('without the start phrase free wording stays conversation, as before', () => {
  assert.deepEqual(scanTranscript(spokenFreely(), policy), []);
});

test('a recording that opens with the start phrase turns free wording into a card to review before it can run', () => {
  const transcript = [segment('Задачи для агентов.', OWNER, 0), segment('Это для агента Клода.', OWNER, 2),
    segment('Для Крабрикса обнови README, файлы не меняй.', OWNER, 6)];
  const { fold } = prepareRecording({ note: null, transcriptComplete: true, transcript }, settings);
  assert.deepEqual(fold.drafts.map(draft => [draft.state, draft.agentKey, draft.route.projectId, draft.reasons,
    draft.constraints.map(item => item.tag)]), [['needs_review', 'claude', 'p_crabrix', ['loose_wording'], ['no_edit']]]);
  const plain = prepareRecording({ note: null, transcriptComplete: true, transcript: transcript.slice(1) }, settings);
  assert.deepEqual(plain.fold.drafts, [], 'the same words without the phrase make no card');
});

test('with no voice set up, whoever said the start phrase is taken as the owner, and every card says so', () => {
  const transcript = [segment('Задачи для агентов. Это для Клода.', 'Анна Тест', 0), segment('Обнови README для Крабрикса.', 'Анна Тест', 4),
    segment('Кодекс, удали ветку.', 'Speaker 2', 9)];
  const { fold } = prepareRecording({ note: null, transcriptComplete: true, transcript },
    { ...settings, speakers: { ownerLabels: [] } });
  assert.deepEqual(fold.drafts.map(draft => [draft.agentKey, draft.state, draft.reasons]),
    [['claude', 'needs_review', ['loose_wording', 'owner_assumed']]]);
  assert.deepEqual(fold.excluded.map(item => item.reason), ['not_owner'], 'another voice still never makes a card');
});

test('what the voice said just before a request goes with it, and a line that takes the request up again joins it', () => {
  const transcript = [segment('Задача для Клода. Смотри, у нас есть Крабрикс, и у него падает сборка на втором запуске.', OWNER, 1),
    segment('Я добавил логи, тебе нужно прочитать, почему она падает, и пересобрать проект.', OWNER, 12),
    segment('Тесты или что там нужно, типа как бы пересобрать его, чтобы всё прошло.', OWNER, 25)];
  const { fold } = prepareRecording({ note: null, transcriptComplete: true, transcript }, settings);
  assert.deepEqual(fold.drafts.map(draft => [draft.agentKey, draft.route.projectId, draft.request]), [['claude', 'p_crabrix',
    'Смотри, у нас есть Крабрикс, и у него падает сборка на втором запуске. Я добавил логи, тебе нужно прочитать, почему она '
    + 'падает, и пересобрать проект. Тесты или что там нужно, типа как бы пересобрать его, чтобы всё прошло.']]);
  assert.equal(fold.drafts[0]!.evidence[0]!.quote, 'Я добавил логи, тебе нужно прочитать, почему она падает, и пересобрать проект.',
    'the quote is still the request itself');
  for (const next of ['Проверь его сборку в SweepLoom.', 'Потом обнови его в SweepLoom.']) {
    assert.deepEqual(loose(segment('Обнови README в Крабриксе.', OWNER, 1), segment(next, OWNER, 5)).map(item => item.request),
      ['Обнови README в Крабриксе.', next], 'a command sharing no words with the open one, or said as the next step, is its own');
  }
  assert.deepEqual(loose(segment('У нас есть Крабрикс.', 'Speaker 2', 1), segment('Обнови README.', OWNER, 5))
    .map(item => item.request), ['Обнови README.'], 'another voice gives no background');
  assert.deepEqual(loose(segment('У нас есть Крабрикс.', OWNER, 1), segment('Ок, понял.', 'Speaker 2', 5),
    segment('Обнови README.', OWNER, 9)).map(item => item.request), ['Обнови README.'], 'another voice in between ends it');
  assert.deepEqual(loose(segment('У нас есть Крабрикс.', OWNER, 1), segment('Обнови README.', OWNER, 5),
    segment('Проверь сборку.', OWNER, 9)).map(item => item.request), ['У нас есть Крабрикс. Обнови README.', 'Проверь сборку.'],
    'background goes to one request only');
  assert.deepEqual(loose(segment('Это для Клода. Что нужно сделать? Обнови README.', OWNER, 1)).map(item => item.request),
    ['Обнови README.'], 'a question or the agent\'s name is no background');
});
