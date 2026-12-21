import assert from 'node:assert/strict';
import test from 'node:test';
import { aliasConflicts, resolveAgent, resolveProject, routeFold, type AgentAlias, type ProjectEntry } from '..';
import { foldDrafts } from '../../drafts';
import { readRecording } from '../../reconcile';
import { agentOf } from '../../reconcile/merge';
import { acceptanceConversation, policy, segment } from '../../extraction/tests/fixtures';

const available = ['claude', 'codex', 'cursor', 'antigravity'] as const;
const agent = (spoken: string, aliases: AgentAlias[] = [], projectId: string | null = null) =>
  resolveAgent({ spoken, key: agentOf(spoken), projectId }, { aliases, available });
const projects: ProjectEntry[] = [
  { id: 'p_crabrix', name: 'Crabrix', aliases: ['Крабрикс'] }, { id: 'p_gopher', name: 'GopherForge' },
  { id: 'p_sweep', name: 'SweepLoom', aliases: ['Свиплум'] }, { id: 'p_lean', name: 'Lean' },
];

test('spoken names resolve to the providers they name, and only to those', () => {
  assert.deepEqual(agent('Клоду'), { status: 'resolved', choice: { provider: 'claude', via: 'builtin' } });
  assert.deepEqual(agent('Кодексу'), { status: 'resolved', choice: { provider: 'codex', via: 'builtin' } });
  assert.deepEqual(agent('GPT'), { status: 'unresolved', reason: 'agent_unresolved' }, 'GPT is no CLI of its own');
  assert.deepEqual(agent('Джемини'), { status: 'unresolved', reason: 'agent_unsupported' }, 'never Antigravity in disguise');
  assert.deepEqual(agent('Квен'), { status: 'unresolved', reason: 'agent_unsupported' });
  assert.deepEqual(agent('Антигравити'), { status: 'resolved', choice: { provider: 'antigravity', via: 'builtin' } });
  assert.deepEqual(agent('Кими'), { status: 'unresolved', reason: 'agent_unavailable' }, 'Kimi Code is not on this computer');
  assert.deepEqual(resolveAgent({ spoken: 'Kimi', key: agentOf('Kimi'), projectId: null }, { aliases: [], available: ['kimi'] }),
    { status: 'resolved', choice: { provider: 'kimi', via: 'builtin' } });
  assert.deepEqual(agent('Грантап'), { status: 'unresolved', reason: 'dispatcher_needs_agent' });
  assert.deepEqual(agent('оба'), { status: 'unresolved', reason: 'agents_unspecified' });
  assert.deepEqual(agent('Грок'), { status: 'unresolved', reason: 'agent_unavailable' }, 'Grok is not on this computer');
  assert.deepEqual(resolveAgent({ spoken: null, key: null, projectId: null }, { aliases: [], available }),
    { status: 'unresolved', reason: 'agent_unresolved' });
});

test('a saved alias maps a name the person chose; a Project alias wins over an account one; explicit wins over all', () => {
  const aliases: AgentAlias[] = [{ name: 'GPT', provider: 'codex', profile: 'Work' },
    { name: 'ДжиПиТи', projectId: 'p_lean', provider: 'claude' }, { name: 'Архитектор', provider: 'claude', effort: 'high' }];
  assert.deepEqual(agent('ДжиПиТи', aliases), { status: 'resolved', choice: { provider: 'codex', profile: 'Work', via: 'alias' } });
  assert.deepEqual(agent('GPT', aliases, 'p_lean'), { status: 'resolved', choice: { provider: 'claude', via: 'project_alias' } });
  assert.deepEqual(agent('Архитектор', aliases), { status: 'resolved', choice: { provider: 'claude', effort: 'high', via: 'alias' } });
  assert.deepEqual(resolveAgent({ spoken: 'GPT', key: 'gpt', projectId: null, explicit: { provider: 'cursor' } },
    { aliases, available }), { status: 'resolved', choice: { provider: 'cursor', via: 'explicit' } });
});

test('saving an alias that already means another agent in the same scope is a collision', () => {
  const existing: AgentAlias[] = [{ name: 'GPT', provider: 'codex' }, { name: 'Ревьюер', projectId: 'p_lean', provider: 'claude' }];
  assert.equal(aliasConflicts(existing, { name: 'ДжиПиТи', provider: 'claude' }).length, 1, 'same family of names');
  assert.equal(aliasConflicts(existing, { name: 'gpt', provider: 'codex' }).length, 0, 'the same mapping again');
  assert.equal(aliasConflicts(existing, { name: 'Ревьюер', provider: 'codex' }).length, 0, 'another scope');
  assert.equal(aliasConflicts(existing, { name: 'Клод', provider: 'codex' }).length, 1, 'a built-in name of another agent');
});

test('the Project is the one the request is for, never one it only mentions', () => {
  const project = (request: string, spokenProject: string | null = null) => resolveProject({ spokenProject, request }, projects);
  assert.deepEqual(project('для Крабрикса сделай как в GopherForge'), { status: 'resolved', projectId: 'p_crabrix', via: 'request' });
  assert.deepEqual(project('проверь план', 'Крабрикс'), { status: 'resolved', projectId: 'p_crabrix', via: 'spoken' });
  assert.deepEqual(project('продолжи задачу OSV в Свиплуме'), { status: 'resolved', projectId: 'p_sweep', via: 'request' });
  assert.deepEqual(project('проверь тесты'), { status: 'unresolved', reason: 'project_unresolved', candidates: [] });
  assert.deepEqual(project('сравни Crabrix и SweepLoom'), { status: 'unresolved', reason: 'project_ambiguous',
    candidates: ['p_crabrix', 'p_sweep'] });
  assert.deepEqual(project('сделай как в GopherForge'), { status: 'unresolved', reason: 'project_unresolved', candidates: [] });
  assert.deepEqual(project('план для Крабриксов'), { status: 'resolved', projectId: 'p_crabrix', via: 'request' });
  assert.deepEqual(project('сделай для Крабрикс-лаборатории'), { status: 'resolved', projectId: 'p_crabrix', via: 'request' });
  assert.deepEqual(project('Leanplum отчёт'), { status: 'unresolved', reason: 'project_unresolved', candidates: [] });
  const twins = [...projects, { id: 'p_crabrix_2', name: 'Crabrix', aliases: [] }];
  assert.deepEqual(resolveProject({ spokenProject: 'Crabrix', request: '' }, twins),
    { status: 'unresolved', reason: 'project_ambiguous', candidates: ['p_crabrix', 'p_crabrix_2'] });
  assert.deepEqual(resolveProject({ spokenProject: null, request: 'x', explicit: 'p_lean' }, projects),
    { status: 'resolved', projectId: 'p_lean', via: 'explicit' });
});

test('acceptance routing: Codex in Crabrix ready, Claude in Crabrix after it, nothing else', () => {
  const fold = foldDrafts(readRecording({ note: null, transcript: acceptanceConversation(), transcriptComplete: true }, policy));
  const routed = routeFold(fold, { aliases: [], available, projects });
  assert.deepEqual(routed.drafts.map(draft => [draft.route.provider, draft.route.projectId, draft.state, draft.reasons]), [
    ['codex', 'p_crabrix', 'ready', []], ['claude', 'p_crabrix', 'waiting', []]]);
  assert.equal(routed.drafts[1]!.route.projectVia, 'dependency');
});

test('unresolved routes leave a draft waiting for a choice, and a continuation always asks which Task', () => {
  const fold = foldDrafts(readRecording({ note: null, transcriptComplete: true, transcript: [
    segment('GPT, проверь логи для Lean.'), segment('Кодекс, продолжи задачу OSV в Свиплуме, без пуша.')] }, policy));
  const routed = routeFold(fold, { aliases: [], available, projects });
  assert.deepEqual(routed.drafts.map(draft => [draft.state, draft.reasons]), [
    ['needs_selection', ['agent_unresolved']], ['needs_selection', ['task_selection']]]);
});

test('a Project name misheard by one letter is a guess the person checks; an exact name always wins', () => {
  const project = (request: string, spokenProject: string | null = null) => resolveProject({ spokenProject, request }, projects);
  assert.deepEqual(project('и для Кабрикса обнови README'), { status: 'resolved', projectId: 'p_crabrix', via: 'near' });
  assert.deepEqual(project('проверь сборку Gopherforce'), { status: 'resolved', projectId: 'p_gopher', via: 'near' });
  assert.deepEqual(project('обнови план', 'Крабрик'), { status: 'resolved', projectId: 'p_crabrix', via: 'near' });
  assert.deepEqual(project('сравни Кабрикс и Свиплам'), { status: 'unresolved', reason: 'project_ambiguous',
    candidates: ['p_crabrix', 'p_sweep'] });
  assert.deepEqual(project('для Крабрикса, не для Свиплама'), { status: 'resolved', projectId: 'p_crabrix', via: 'request' });
  for (const far of ['план для Клина', 'обнови Кабриолет', 'сделай как в Gopherforce']) {
    assert.equal(project(far).status, 'unresolved', far);
  }
  const fold = foldDrafts(readRecording({ note: null, transcriptComplete: true,
    transcript: [segment('Кодекс, для Кабрикса обнови README.')] }, policy));
  const routed = routeFold(fold, { aliases: [], available, projects });
  assert.deepEqual(routed.drafts.map(draft => [draft.route.projectId, draft.route.projectVia, draft.state, draft.reasons]),
    [['p_crabrix', 'near', 'needs_review', ['project_guessed']]]);
});
