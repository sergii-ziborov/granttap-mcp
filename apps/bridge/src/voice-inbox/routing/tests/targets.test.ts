import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveComputer, resolveEffort, resolveModel, routeFold, type ComputerEntry, type ProjectEntry } from '..';
import { foldDrafts } from '../../drafts';
import { readRecording } from '../../reconcile';
import { policy, segment } from '../../extraction/tests/fixtures';

/** Synthetic computers and catalogs; the names are made up. */
const computers: ComputerEntry[] = [
  { id: 'mac-studio', name: 'Mac Studio', aliases: ['Студия'], providers: ['claude', 'codex'], models: [
    { provider: 'claude', id: 'opus', label: 'Opus' },
    { provider: 'claude', id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'max'] },
    { provider: 'claude', id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
    { provider: 'codex', id: 'gpt-5.5', label: 'GPT-5.5', efforts: ['low', 'medium', 'high', 'xhigh'] },
    { provider: 'codex', id: 'gpt-6-sol', label: 'GPT-6 Sol' }] },
  { id: 'mbp', name: 'MacBook Pro Anna', aliases: ['Ноут'], providers: ['claude', 'cursor'],
    models: [{ provider: 'claude', id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }] },
  { id: 'desktop-7f3k', name: 'DESKTOP-7F3K', aliases: ['Винда'], providers: ['codex', 'grok'] },
];
const catalog = { computers, defaultComputer: 'mac-studio' };
const computer = (request: string, projectComputers?: readonly string[], explicit?: string) =>
  resolveComputer({ request, ...(projectComputers ? { projectComputers } : {}), ...(explicit ? { explicit } : {}) }, catalog);
const studio = computers[0]!;

test('the computer is the one said after "на", by name, alias or kind, and only among the person\'s computers', () => {
  assert.deepEqual(computer('на Студии обнови README'), { status: 'resolved', computerId: 'mac-studio', via: 'spoken' });
  assert.deepEqual(computer('отправь на Ноут, пусть проверит'), { status: 'resolved', computerId: 'mbp', via: 'spoken' });
  assert.deepEqual(computer('на моём ноутбуке проверь тесты'), { status: 'resolved', computerId: 'mbp', via: 'spoken' },
    'a MacBook is the laptop');
  assert.deepEqual(computer('на Винде запусти тесты'), { status: 'resolved', computerId: 'desktop-7f3k', via: 'spoken' });
  assert.deepEqual(computer('запусти это on Mac Studio'), { status: 'resolved', computerId: 'mac-studio', via: 'spoken' });
  assert.deepEqual(computer('на маке собери'), { status: 'unresolved', reason: 'computer_ambiguous',
    candidates: ['mac-studio', 'mbp'] }, 'two Macs: the person chooses');
  for (const request of ['сделай сборку для мака', 'добавь на сайт карточки', 'обнови README']) {
    assert.deepEqual(computer(request), { status: 'resolved', computerId: 'mac-studio', via: 'default' }, request);
  }
});

test('without a spoken computer the Project decides, then the default; a Project never runs where it has no folder', () => {
  assert.deepEqual(computer('обнови README', ['mbp']), { status: 'resolved', computerId: 'mbp', via: 'project' });
  assert.deepEqual(computer('обнови README', ['mbp', 'mac-studio']), { status: 'resolved', computerId: 'mac-studio', via: 'default' });
  assert.deepEqual(computer('обнови README', ['mbp', 'desktop-7f3k']), { status: 'unresolved', reason: 'computer_unresolved',
    candidates: ['mbp', 'desktop-7f3k'] });
  assert.deepEqual(computer('на Винде обнови README', ['mbp']), { status: 'unresolved', reason: 'computer_unbound',
    candidates: ['mbp'] });
  assert.deepEqual(computer('на Винде обнови README', undefined, 'mbp'), { status: 'resolved', computerId: 'mbp', via: 'explicit' });
  assert.equal(resolveComputer({ request: 'на Студии' }, { computers: [] }), null, 'no computers known: nothing to route');
});

test('a spoken model is taken from the catalog the chosen computer advertises for that agent', () => {
  const model = (request: string, provider: 'claude' | 'codex' | null = 'claude', on: ComputerEntry = studio) =>
    resolveModel({ request, provider }, on);
  assert.deepEqual(model('в Опусе обнови README'), { status: 'resolved', model: 'opus', provider: 'claude' },
    'a family name takes its plain alias');
  assert.deepEqual(model('в Опусе 5.5 обнови README'), { status: 'resolved', model: 'claude-opus-5-5', provider: 'claude' });
  assert.deepEqual(model('пусть Соннет проверит'), { status: 'resolved', model: 'claude-sonnet-5-5', provider: 'claude' });
  assert.deepEqual(model('проверь в GPT 5.5', 'codex'), { status: 'resolved', model: 'gpt-5.5', provider: 'codex' });
  assert.deepEqual(model('сделай на Соле', 'codex'), { status: 'resolved', model: 'gpt-6-sol', provider: 'codex' });
  assert.deepEqual(model('в Опусе обнови README', 'claude', computers[1]), { status: 'unresolved', reason: 'model_unavailable' },
    'that laptop has no Opus');
  assert.deepEqual(model('в Опусе обнови README', null), { status: 'resolved', model: 'opus', provider: 'claude' },
    'with no agent named the model tells which one');
  for (const request of ['обнови README', 'расскажи про солнце', 'на сайте луна и сол', 'Sol, проверь']) {
    assert.equal(model(request, 'codex'), null, request);
  }
});

test('a spoken effort needs its cue word and must be one the model offers', () => {
  const effort = (request: string, efforts?: readonly string[]) =>
    resolveEffort(request, efforts as Parameters<typeof resolveEffort>[1]);
  assert.deepEqual(effort('с высоким effort обнови README'), { status: 'resolved', effort: 'high' });
  assert.deepEqual(effort('думай на максималках'), { status: 'resolved', effort: 'max' });
  assert.deepEqual(effort('в режиме ультра проверь'), { status: 'resolved', effort: 'ultra' });
  assert.deepEqual(effort('effort ultra', ['low', 'high', 'xhigh']), { status: 'unresolved', reason: 'effort_unavailable' });
  for (const request of ['высокий приоритет', 'возьми Mac Studio Ultra', 'обнови README']) assert.equal(effort(request), null, request);
});

test('a card says the computer, model and effort it would run with, and asks when the computer lacks the agent', () => {
  const projects: ProjectEntry[] = [{ id: 'p_crabrix', name: 'Crabrix', aliases: ['Крабрикс'], computers: ['mac-studio', 'mbp'] }];
  const route = (...lines: string[]) => routeFold(foldDrafts(readRecording({ note: null, transcriptComplete: true,
    transcript: lines.map((line, index) => segment(line, undefined, index * 5)) }, policy)),
  { aliases: [], available: [], projects, computers, defaultComputer: 'mac-studio' }).drafts
    .map(draft => [draft.state, draft.route.provider, draft.route.computerId, draft.route.model, draft.route.effort, draft.reasons]);
  assert.deepEqual(route('Клод, на Студии в Опусе с высоким effort обнови README для Крабрикса.'),
    [['ready', 'claude', 'mac-studio', 'opus', 'high', []]]);
  assert.deepEqual(route('Кодекс, на Ноуте проверь тесты Крабрикса.'),
    [['needs_selection', undefined, 'mbp', undefined, undefined, ['agent_unavailable']]], 'no Codex on that laptop');
  assert.deepEqual(route('Клод, на Ноуте в Опусе проверь тесты Крабрикса.'),
    [['needs_selection', 'claude', 'mbp', undefined, undefined, ['model_unavailable']]]);
});
