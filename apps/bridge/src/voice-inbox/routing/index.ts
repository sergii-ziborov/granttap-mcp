import type { CodingAgent } from '../../../../../packages/protocol/schema';
import { settle, type DraftFold, type Exclusion, type VoiceDraft } from '../drafts';
import { resolveAgent, type AgentAlias, type AgentChoice, type AgentSettings } from './agents';
import { resolveProject, type ProjectEntry } from './projects';

export { aliasConflicts, resolveAgent, type AgentAlias, type AgentChoice, type AgentResolution, type AgentSettings,
  type Effort } from './agents';
export { resolveProject, type ProjectEntry, type ProjectResolution } from './projects';

/** Where a draft would go. Absent fields are still to be chosen; nothing here is permission to run. */
export type Route = Partial<Omit<AgentChoice, 'via'>> & { agentVia?: AgentChoice['via'];
  projectId?: string; projectVia?: 'explicit' | 'spoken' | 'request' | 'near' | 'dependency'; projectCandidates?: string[] };
export type RoutedDraft = VoiceDraft & { route: Route };
export type RoutedFold = { drafts: RoutedDraft[]; excluded: Exclusion[] };

export type RoutingContext = {
  aliases: readonly AgentAlias[];
  /** Providers enabled on the computer that would run the work. */
  available: readonly CodingAgent[];
  /** Projects the person allowed Voice Inbox to use. */
  projects: readonly ProjectEntry[];
  /** What the person chose on a card; it wins over anything heard. */
  choices?: Readonly<Record<string, { agent?: AgentSettings; projectId?: string }>>;
};

function routeOne(draft: VoiceDraft, context: RoutingContext, routed: Map<string, RoutedDraft>): RoutedDraft {
  const choice = context.choices?.[draft.key];
  const reasons = draft.reasons.filter(reason => !reason.startsWith('agent') && !reason.startsWith('project')
    && reason !== 'task_selection' && reason !== 'dispatcher_needs_agent');
  const next: RoutedDraft = { ...draft, reasons, route: {} };
  const project = resolveProject({ spokenProject: draft.spokenProject, request: draft.request,
    ...(choice?.projectId === undefined ? {} : { explicit: choice.projectId }) }, context.projects);
  const inherited = new Set(draft.after.map(key => routed.get(key)?.route.projectId));
  if (project.status === 'resolved') {
    next.route = { projectId: project.projectId, projectVia: project.via };
    if (project.via === 'near' && draft.kind !== 'remember' && draft.kind !== 'suggest') next.reasons.push('project_guessed');
  }
  else if (draft.after.length > 0 && inherited.size === 1 && [...inherited][0] !== undefined) {
    next.route = { projectId: [...inherited][0]!, projectVia: 'dependency' };
  } else {
    next.route = project.candidates.length > 0 ? { projectCandidates: project.candidates } : {};
    if (draft.kind !== 'remember' && draft.kind !== 'suggest') next.reasons.push(project.reason);
  }
  if (draft.kind !== 'remember') {
    const agent = resolveAgent({ spoken: draft.spokenAgent, key: draft.agentKey, projectId: next.route.projectId ?? null,
      ...(choice?.agent ? { explicit: choice.agent } : {}) }, context);
    if (agent.status === 'resolved') {
      const { via, ...settings } = agent.choice;
      next.route = { ...settings, agentVia: via, ...next.route };
    } else if (draft.kind !== 'suggest') next.reasons.unshift(agent.reason);
  }
  if (draft.kind === 'continue') next.reasons.push('task_selection');
  next.state = settle(next);
  return next;
}

/** Adds a route to every draft, in order, so a later step can take its prerequisite's Project. */
export function routeFold(fold: DraftFold, context: RoutingContext): RoutedFold {
  const routed = new Map<string, RoutedDraft>();
  for (const draft of fold.drafts) routed.set(draft.key, routeOne(draft, context, routed));
  return { drafts: [...routed.values()], excluded: fold.excluded };
}
