import type { CodingAgent } from '../../../../../packages/protocol/schema';
import { settle, type DraftFold, type Exclusion, type VoiceDraft } from '../drafts';
import { resolveAgent, type AgentAlias, type AgentChoice, type AgentSettings } from './agents';
import { resolveComputer, type ComputerEntry } from './computers';
import { resolveEffort, resolveModel } from './models';
import { resolveProject, type ProjectEntry } from './projects';

export { aliasConflicts, resolveAgent, type AgentAlias, type AgentChoice, type AgentResolution, type AgentSettings,
  type Effort } from './agents';
export { resolveComputer, type ComputerCatalog, type ComputerEntry, type ComputerResolution, type ModelEntry } from './computers';
export { resolveEffort, resolveModel, type EffortResolution, type ModelResolution } from './models';
export { resolveProject, type ProjectEntry, type ProjectResolution } from './projects';

/** Where a draft would go. Absent fields are still to be chosen; nothing here is permission to run. */
export type Route = Partial<Omit<AgentChoice, 'via'>> & { agentVia?: AgentChoice['via'] | 'model';
  projectId?: string; projectVia?: 'explicit' | 'spoken' | 'request' | 'near' | 'dependency'; projectCandidates?: string[];
  computerId?: string; computerVia?: 'explicit' | 'spoken' | 'project' | 'default'; computerCandidates?: string[];
  modelVia?: 'spoken' | 'explicit' };
export type RoutedDraft = VoiceDraft & { route: Route };
export type RoutedFold = { drafts: RoutedDraft[]; excluded: Exclusion[] };

export type RoutingContext = {
  aliases: readonly AgentAlias[];
  /** Providers enabled on the computer that would run the work. */
  available: readonly CodingAgent[];
  /** Projects the person allowed Voice Inbox to use. */
  projects: readonly ProjectEntry[];
  /** What the person chose on a card; it wins over anything heard. */
  choices?: Readonly<Record<string, { agent?: AgentSettings; projectId?: string; computerId?: string }>>;
  /** The person's computers, their agents and models; with them `available` is the chosen computer's agents. */
  computers?: readonly ComputerEntry[];
  /** Where work goes when neither the request nor its Project names a computer. */
  defaultComputer?: string;
};

const NO_TARGET = new Set(['remember', 'suggest']);

/** The computer, then the model and effort the request names on it. */
type Choice = NonNullable<RoutingContext['choices']>[string];

function target(draft: VoiceDraft, context: RoutingContext, next: RoutedDraft, choice: Choice | undefined): ComputerEntry | null {
  const project = context.projects.find(item => item.id === next.route.projectId);
  const found = resolveComputer({ request: draft.request, ...(choice?.computerId ? { explicit: choice.computerId } : {}),
    ...(project?.computers ? { projectComputers: project.computers } : {}) }, context);
  if (found === null) return null;
  if (found.status === 'resolved') {
    next.route = { ...next.route, computerId: found.computerId, computerVia: found.via };
    return context.computers!.find(item => item.id === found.computerId)!;
  }
  next.route = { ...next.route, ...(found.candidates.length > 0 ? { computerCandidates: found.candidates } : {}) };
  if (!NO_TARGET.has(draft.kind)) next.reasons.push(found.reason);
  return null;
}

function modelAndEffort(draft: VoiceDraft, computer: ComputerEntry | null, next: RoutedDraft): void {
  if (draft.kind === 'remember') return;
  const model = computer ? resolveModel({ request: draft.request, provider: next.route.provider ?? null }, computer) : null;
  if (model?.status === 'resolved') {
    const named = draft.agentKey !== null || draft.spokenAgent !== null;
    if (next.route.provider === undefined && !named) {
      next.route = { ...next.route, provider: model.provider, agentVia: 'model' };
      next.reasons = next.reasons.filter(reason => reason !== 'agent_unresolved');
    }
    if (next.route.provider === model.provider) next.route = { ...next.route, model: model.model, modelVia: 'spoken' };
  } else if (model?.status === 'unresolved') next.reasons.push(model.reason);
  const offered = computer?.models?.find(item => item.id === next.route.model && item.provider === next.route.provider)?.efforts;
  const effort = resolveEffort(draft.request, offered);
  if (effort?.status === 'resolved') next.route = { ...next.route, effort: effort.effort };
  else if (effort?.status === 'unresolved') next.reasons.push(effort.reason);
}

function routeOne(draft: VoiceDraft, context: RoutingContext, routed: Map<string, RoutedDraft>): RoutedDraft {
  const choice = context.choices?.[draft.key];
  const reasons = draft.reasons.filter(reason => !/^(agent|project|computer|model_|effort_)/u.test(reason)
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
  const computer = target(draft, context, next, choice);
  if (draft.kind !== 'remember') {
    const available = computer?.providers ?? (context.computers?.length
      ? [...new Set(context.computers.flatMap(item => item.providers))] : context.available);
    const agent = resolveAgent({ spoken: draft.spokenAgent, key: draft.agentKey, projectId: next.route.projectId ?? null,
      ...(choice?.agent ? { explicit: choice.agent } : {}) }, { aliases: context.aliases, available });
    if (agent.status === 'resolved') {
      const { via, ...settings } = agent.choice;
      next.route = { ...settings, agentVia: via, ...next.route };
    } else if (draft.kind !== 'suggest') next.reasons.unshift(agent.reason);
  }
  modelAndEffort(draft, computer, next);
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
