import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_START_PHRASES, openingVerdict, startPhraseProblem, withoutStartPhrase } from '../opening';
import { prepareRecording } from '../..';
import { settings } from '../../store/tests/fixture';
import { OWNER, segment, smallTalk } from './fixtures';

const PHRASES = DEFAULT_START_PHRASES;
const request = () => segment('Кодекс, для Крабрикса обнови README.', OWNER, 8);

test('the start phrase is heard through usual mishearings, filler before it and a split between lines', () => {
  for (const said of ['ГрантТап, задачи.', 'Грант тап задачи', 'Гранд тэп, задачи!', 'Ну, так. Грант-Тап — задачи.',
    'Задачи для агентов.', 'GrantTap, tasks.', 'Grand tab tasks', 'Tasks for agents, please.']) {
    assert.equal(openingVerdict([segment(said, OWNER, 1), request()], true, PHRASES), 'found', said);
  }
  assert.equal(openingVerdict([segment('Грант тап,', OWNER, 1), segment('задачи.', 'Speaker 2', 3), request()], true, PHRASES), 'found');
});

test('ordinary openings and a phrase said later in the meeting do not open the recording', () => {
  for (const said of ['Давайте начнём, сегодня обсуждаем релиз.', 'Grant application is due on Friday.', 'Задачи на неделю такие.',
    'Гранты и задачи по бюджету.', 'Tasks for the agency are late.']) {
    assert.equal(openingVerdict([segment(said, OWNER, 1), request()], true, PHRASES), 'absent', said);
  }
  const later = [...smallTalk(6, 0), segment('ГрантТап, задачи.', OWNER, 60)];
  assert.equal(openingVerdict(later, false, PHRASES), 'absent', 'thirty seconds after the first words are already past');
  const afterSilence = [segment('ГрантТап, задачи.', OWNER, 95), request()];
  assert.equal(openingVerdict(afterSilence, true, PHRASES), 'found', 'counted from the first words, not from the start of the file');
});

test('without times the first five lines are the opening; an opening still being written is undecided', () => {
  const untimed = (...texts: string[]) => texts.map(text => segment(text, OWNER));
  assert.equal(openingVerdict(untimed('Так.', 'Ага.', 'Ну.', 'Слышно?', 'Задачи для агентов.'), false, PHRASES), 'found');
  assert.equal(openingVerdict(untimed('Так.', 'Ага.', 'Ну.', 'Слышно?', 'Да.', 'Задачи для агентов.'), false, PHRASES), 'absent');
  assert.equal(openingVerdict(untimed('Так.', 'Ага.'), false, PHRASES), 'undecided');
  assert.equal(openingVerdict(untimed('Так.', 'Ага.'), true, PHRASES), 'absent', 'a short recording that is complete');
  assert.equal(openingVerdict(smallTalk(3, 0), false, PHRASES), 'undecided', 'all within the first seconds, more may follow');
  assert.equal(openingVerdict([], true, PHRASES), 'absent');
  assert.equal(openingVerdict(smallTalk(2, 0), true, []), 'found', 'no phrase configured: every recording is read');
});

test('a phrase too short to tell from ordinary speech is refused', () => {
  assert.match(startPhraseProblem('Ок, Тап') ?? '', /at least 6 letters/);
  assert.equal(startPhraseProblem('Задачи для агентов'), null);
  assert.ok(DEFAULT_START_PHRASES.every(phrase => startPhraseProblem(phrase) === null));
});

test('the phrase is a switch, not a request: it is cut out of the opening before the recording is read', () => {
  const material = (...lines: ReturnType<typeof segment>[]) => ({ note: null, transcriptComplete: true, transcript: lines });
  const mixed = withoutStartPhrase(material(segment('ГрантТап, задачи. Кодекс, обнови README.', OWNER, 1)), PHRASES);
  assert.deepEqual([mixed.opened, mixed.opener, mixed.material.transcript!.map(line => line.text)],
    [true, OWNER, ['Кодекс, обнови README.']], 'the voice that said the phrase is kept');
  const alone = withoutStartPhrase(material(segment('Гранд тэп, задачи!', OWNER, 1), request()), PHRASES);
  assert.deepEqual(alone.material.transcript!.map(line => line.text), ['Кодекс, для Крабрикса обнови README.']);
  const untouched = material(segment('Давайте начнём.', OWNER, 1), request());
  assert.deepEqual(withoutStartPhrase(untouched, PHRASES), { material: untouched, opened: false, opener: null });
  for (const said of ['Грант тап, задачи.', 'GrantTap, tasks.', 'ГрантТап, задачи.']) {
    const { fold } = prepareRecording(material(segment(said, OWNER, 1), request()), settings);
    assert.deepEqual(fold.drafts.map(draft => draft.agentKey), ['codex'], said);
  }
  const named = prepareRecording(material(segment('ГрантТап, сделай план для Крабрикса.', OWNER, 1)), { ...settings, startPhrases: [] });
  assert.deepEqual(named.fold.drafts.map(draft => draft.agentKey), ['granttap'], 'GrantTap spelled with a double t is still GrantTap');
});

test('a start phrase may name the agent the tasks are for, and the card keeps that agent', () => {
  const material = (...lines: ReturnType<typeof segment>[]) => ({ note: null, transcriptComplete: true, transcript: lines });
  for (const said of ['Задача для Клода.', 'Задачи для Клода.', 'Задача для флора.', 'Задача для Кодекса.', 'Task for Claude.']) {
    assert.equal(openingVerdict([segment(said, OWNER, 1), request()], true, PHRASES), 'found', said);
  }
  for (const said of ['Задача для команды такая.', 'Task for the client is late.']) {
    assert.equal(openingVerdict([segment(said, OWNER, 1), request()], true, PHRASES), 'absent', said);
  }
  const misheard = withoutStartPhrase(material(segment('Задача для флора. Смотри, в Крабриксе нужно прочитать README.', OWNER, 1)), PHRASES);
  assert.deepEqual(misheard.material.transcript!.map(line => line.text), ['Клод. Смотри, в Крабриксе нужно прочитать README.'],
    'the misheard name is replaced by the agent the phrase stands for');
  const said = (text: string) => prepareRecording(material(segment(text, OWNER, 1)), settings).fold.drafts;
  assert.deepEqual(said('Задача для флора. Смотри, в Крабриксе нужно прочитать README.').map(draft => [draft.agentKey, draft.route.provider]),
    [['claude', 'claude']]);
  assert.deepEqual(said('Задача для Кодекса. Для Крабрикса обнови README.').map(draft => draft.agentKey), ['codex']);
  assert.deepEqual(said('Задача для Клода. Кодекс, для Крабрикса обнови README.').map(draft => draft.agentKey), ['codex'],
    'an agent named in the request itself wins over the one in the phrase');
});
