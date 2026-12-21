import type { CodingAgent } from '../../../../../packages/protocol/schema';
import type { AgentKey } from '../extraction/lexicon';
import { agentOf } from '../reconcile/merge';
import { isName } from './names';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';

/**
 * A name the person taught GrantTap: "GPT → Codex", "Архитектор → Claude, effort high". Scoped to the
 * account, or to one Project, where it wins. Choosing a profile here never grants any permission.
 */
export type AgentAlias = { name: string; projectId?: string; provider: CodingAgent; profile?: string; model?: string;
  effort?: Effort };
export type AgentSettings = Omit<AgentAlias, 'name' | 'projectId'>;
export type AgentChoice = AgentSettings & { via: 'explicit' | 'project_alias' | 'alias' | 'builtin' };
export type AgentReason = 'agent_unresolved' | 'agent_unsupported' | 'agent_unavailable' | 'agents_unspecified'
  | 'dispatcher_needs_agent';
export type AgentResolution = { status: 'resolved'; choice: AgentChoice } | { status: 'unresolved'; reason: AgentReason };

export type AgentInput = { spoken: string | null; key: AgentKey | null; projectId: string | null; explicit?: AgentSettings };
export type AgentCatalog = { aliases: readonly AgentAlias[]; available: readonly CodingAgent[] };

const BUILTIN: Partial<Record<AgentKey, CodingAgent>> = { claude: 'claude', codex: 'codex', cursor: 'cursor', grok: 'grok',
  antigravity: 'antigravity', kimi: 'kimi' };
const UNRESOLVED: Partial<Record<AgentKey, AgentReason>> = { gpt: 'agent_unresolved', gemini: 'agent_unsupported',
  qwen: 'agent_unsupported', granttap: 'dispatcher_needs_agent', both: 'agents_unspecified' };

/** Same name or the same family of spoken names ("GPT", "ДжиПиТи"). */
function sameName(a: string, b: string): boolean {
  const family = agentOf(a);
  return isName(a, b) || isName(b, a) || (family !== null && family === agentOf(b));
}

function settings(alias: AgentAlias): AgentSettings {
  const { name: _name, projectId: _project, ...rest } = alias;
  return rest;
}

const sameTarget = (a: AgentSettings, b: AgentSettings) => a.provider === b.provider && a.profile === b.profile
  && a.model === b.model && a.effort === b.effort;

function fromAliases(input: AgentInput, aliases: readonly AgentAlias[]): AgentChoice | 'conflict' | null {
  const spoken = input.spoken ?? '';
  for (const [via, scope] of [['project_alias', input.projectId], ['alias', undefined]] as const) {
    if (via === 'project_alias' && !scope) continue;
    const matches = aliases.filter(alias => alias.projectId === scope && sameName(spoken, alias.name)).map(settings);
    if (matches.length === 0) continue;
    if (matches.some(match => !sameTarget(match, matches[0]!))) return 'conflict';
    return { ...matches[0]!, via };
  }
  return null;
}

export function resolveAgent(input: AgentInput, catalog: AgentCatalog): AgentResolution {
  let choice: AgentChoice | null = input.explicit ? { ...input.explicit, via: 'explicit' } : null;
  if (!choice && input.spoken) {
    const aliased = fromAliases(input, catalog.aliases);
    if (aliased === 'conflict') return { status: 'unresolved', reason: 'agent_unresolved' };
    choice = aliased;
  }
  if (!choice) {
    const provider = input.key ? BUILTIN[input.key] : undefined;
    if (!provider) return { status: 'unresolved', reason: (input.key && UNRESOLVED[input.key]) || 'agent_unresolved' };
    choice = { provider, via: 'builtin' };
  }
  if (!catalog.available.includes(choice.provider)) return { status: 'unresolved', reason: 'agent_unavailable' };
  return { status: 'resolved', choice };
}

/** Saved aliases (or built-in names) the new one would contradict in its own scope. */
export function aliasConflicts(existing: readonly AgentAlias[], candidate: AgentAlias): AgentAlias[] {
  const conflicts = existing.filter(alias => alias.projectId === candidate.projectId && sameName(alias.name, candidate.name)
    && !sameTarget(settings(alias), settings(candidate)));
  const family = agentOf(candidate.name), builtin = family ? BUILTIN[family] : undefined;
  if (builtin && builtin !== candidate.provider) conflicts.push({ name: candidate.name, provider: builtin });
  return conflicts;
}
