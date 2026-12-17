import type { SpeakerStatus } from '../material';
import type { AgentKey } from '../extraction/lexicon';
import type { Constraint } from '../extraction/scan';
import type { Finding, Reading } from '../reconcile';

export type DraftKind = 'new' | 'continue' | 'research' | 'remember' | 'suggest';
/**
 * `ready` waits only for the person's Run; `waiting` is ready but runs after its prerequisites' results;
 * `needs_selection` lacks an agent, Project or Task; `needs_review` has a doubt to look at; `blocked`
 * cannot run until edited and confirmed by hand; `knowledge` and `suggestion` are their own sections.
 */
export type DraftState = 'ready' | 'waiting' | 'needs_selection' | 'needs_review' | 'blocked' | 'cancelled'
  | 'suggestion' | 'knowledge';
export type DraftEvidence = { finding: string; role: 'request' | 'amend' | 'cancel'; quote: string; segmentIds: string[];
  startMs?: number; timeExact: boolean; speakerLabel: string | null };

export type VoiceDraft = {
  key: string; group: string; revision: number; kind: DraftKind; speaker: SpeakerStatus;
  spokenAgent: string | null; agentKey: AgentKey | null; spokenProject: string | null;
  request: string; result: string | null; due: string | null; constraints: Constraint[];
  after: string[]; evidence: DraftEvidence[]; withdrawn: boolean; state: DraftState; reasons: string[];
};
export type Exclusion = { finding: string; reason: 'not_owner' | 'policy_change_refused'; speakerLabel: string | null };
export type DraftFold = { drafts: VoiceDraft[]; excluded: Exclusion[] };

const TASK_KINDS = new Set(['new', 'continue', 'research', 'remember', 'suggest']);
export const BLOCKING = new Set(['quote_not_found', 'unverified_note', 'unresolved_dependency', 'dependency_cycle',
  'dependency_cancelled', 'dependency_excluded']);
export const SELECTION = new Set(['agent_unresolved', 'agent_unsupported', 'agent_unavailable', 'agents_unspecified',
  'dispatcher_needs_agent', 'project_unresolved', 'project_ambiguous', 'task_selection', 'computer_unresolved',
  'computer_ambiguous', 'computer_unbound', 'model_unavailable', 'effort_unavailable']);
const RESOLVED_HERE = new Set(['ambiguous_ref', 'unresolved_ref']);

/** The state a draft's reasons leave it in. Called again whenever routing adds or clears a reason. */
export function settle(draft: Pick<VoiceDraft, 'withdrawn' | 'reasons' | 'kind' | 'after'>): DraftState {
  if (draft.withdrawn) return 'cancelled';
  if (draft.reasons.some(reason => BLOCKING.has(reason))) return 'blocked';
  if (draft.kind === 'remember') return 'knowledge';
  if (draft.kind === 'suggest') return 'suggestion';
  if (draft.reasons.some(reason => !SELECTION.has(reason))) return 'needs_review';
  if (draft.reasons.length > 0) return 'needs_selection';
  return draft.after.length > 0 ? 'waiting' : 'ready';
}

function evidence(finding: Finding, role: DraftEvidence['role']): DraftEvidence {
  return { finding: finding.key, role, quote: finding.quote, segmentIds: finding.segmentIds,
    ...(finding.startMs === undefined ? {} : { startMs: finding.startMs }), timeExact: finding.timeExact,
    speakerLabel: finding.speakerLabel };
}

function addReason(draft: VoiceDraft, reason: string): void {
  if (!draft.reasons.includes(reason)) draft.reasons.push(reason);
}

type Folding = { reading: Reading; drafts: Map<string, VoiceDraft>; owner: Map<string, string>; result: DraftFold };

/** Heard in someone else's voice. A finding the transcript never placed has no speaker to judge. */
function foreign(folding: Folding, finding: Finding): boolean {
  if (finding.segmentIds.length === 0) return false;
  return finding.speaker === 'other' || (finding.speaker === 'unlabeled' && folding.reading.ownerHeard);
}

function request(folding: Folding, finding: Finding): void {
  const reasons = finding.issues.filter(issue => !RESOLVED_HERE.has(issue));
  if (finding.speaker === 'unlabeled' && finding.segmentIds.length > 0) reasons.unshift('speaker_unverified');
  const draft: VoiceDraft = { key: finding.key, group: finding.key, revision: 1, kind: finding.kind as DraftKind,
    speaker: finding.speaker, spokenAgent: finding.spokenAgent, agentKey: finding.agentKey,
    spokenProject: finding.spokenProject, request: finding.request, result: finding.result, due: finding.due,
    constraints: [...finding.constraints], after: [...finding.after], evidence: [evidence(finding, 'request')],
    withdrawn: false, state: 'ready', reasons };
  folding.drafts.set(draft.key, draft);
  folding.owner.set(finding.key, draft.key);
}

/** A handover or withdrawal; one whose target is unclear holds every earlier request of that speaker. */
function correction(folding: Folding, finding: Finding): void {
  const target = finding.ref === null ? undefined : folding.drafts.get(folding.owner.get(finding.ref) ?? '');
  if (!target) {
    const reason = finding.kind === 'cancel' ? 'ambiguous_withdrawal' : 'ambiguous_correction';
    for (const draft of folding.drafts.values()) {
      if (!draft.withdrawn && draft.evidence[0]!.speakerLabel === finding.speakerLabel) addReason(draft, reason);
    }
    return;
  }
  folding.owner.set(finding.key, target.key);
  target.evidence.push(evidence(finding, finding.kind === 'cancel' ? 'cancel' : 'amend'));
  target.revision += 1;
  for (const issue of finding.issues) if (!RESOLVED_HERE.has(issue) && issue !== 'missed_by_template') addReason(target, issue);
  if (finding.kind === 'cancel') {
    target.withdrawn = true;
    if (!finding.sources.includes('transcript')) addReason(target, 'withdrawal_unverified');
    return;
  }
  if (finding.agentKey) { target.agentKey = finding.agentKey; target.spokenAgent = finding.spokenAgent; }
  if (finding.spokenProject) target.spokenProject = finding.spokenProject;
  for (const item of finding.constraints) if (!target.constraints.some(known => known.tag === item.tag)) target.constraints.push(item);
}

function dependencies(folding: Folding, excluded: Set<string>): void {
  const drafts = [...folding.drafts.values()];
  for (const draft of drafts) {
    const mapped = draft.after.map(key => excluded.has(key) ? 'excluded' : folding.owner.get(key) ?? 'missing');
    if (mapped.includes('excluded')) addReason(draft, 'dependency_excluded');
    draft.after = [...new Set(mapped.filter(key => folding.drafts.has(key) && key !== draft.key))];
    if (draft.after.some(key => folding.drafts.get(key)!.withdrawn)) addReason(draft, 'dependency_cancelled');
  }
  const visiting = new Set<string>(), done = new Set<string>();
  const visit = (key: string, path: string[]): void => {
    if (visiting.has(key)) { for (const member of path.slice(path.indexOf(key))) addReason(folding.drafts.get(member)!, 'dependency_cycle'); return; }
    if (done.has(key)) return;
    visiting.add(key);
    for (const next of folding.drafts.get(key)!.after) visit(next, [...path, next]);
    visiting.delete(key); done.add(key);
  };
  for (const draft of drafts) visit(draft.key, [draft.key]);
  const root = (key: string): string => { const group = folding.drafts.get(key)!.group; return group === key ? key : root(group); };
  for (const draft of drafts) {
    for (const key of draft.after) {
      const [a, b] = [root(draft.key), root(key)].sort((x, y) => Number(x.slice(1)) - Number(y.slice(1)));
      folding.drafts.get(b!)!.group = a!;
    }
  }
  for (const draft of drafts) draft.group = root(draft.key);
}

/** Turns the reconciled findings of one recording into drafts, in the order the requests were made. */
export function foldDrafts(reading: Reading): DraftFold {
  const folding: Folding = { reading, drafts: new Map(), owner: new Map(), result: { drafts: [], excluded: [] } };
  const excluded = new Set<string>();
  for (const finding of reading.findings) {
    const reason = finding.kind === 'refused' ? 'policy_change_refused' : foreign(folding, finding) ? 'not_owner' : null;
    if (reason) {
      excluded.add(finding.key);
      folding.result.excluded.push({ finding: finding.key, reason, speakerLabel: finding.speakerLabel });
    } else if (TASK_KINDS.has(finding.kind)) request(folding, finding);
    else correction(folding, finding);
  }
  dependencies(folding, excluded);
  folding.result.drafts = [...folding.drafts.values()];
  for (const draft of folding.result.drafts) {
    if (draft.agentKey === 'both') addReason(draft, 'agents_unspecified');
    draft.state = settle(draft);
  }
  return folding.result;
}
