import { createHash } from 'node:crypto';
import type { CodingAgent } from '../../../../../packages/protocol/schema';
import type { Effort } from '../routing';
import { BLOCKING, SELECTION, settle } from '../drafts';
import { payloadDigest } from './ingest';
import { SETTLED, type Decision, type StoredDraft, type VoiceInboxState } from './records';

/**
 * A person's change to a card from any of their devices: the outgoing text, the agent, the Project, or
 * taking the card's review reasons as their own. Like a decision it names the revision and epoch it saw;
 * an accepted edit makes a new revision and digest, so a screen from before it can no longer run the card.
 */
export type EditCommand = Pick<Decision, 'commandId' | 'draftId' | 'expectedRevision' | 'epoch' | 'peer'> & {
  changes: { text?: string; provider?: CodingAgent; projectId?: string; computerId?: string; model?: string | null;
    effort?: Effort | null; confirmed?: true };
};
export type EditResult = { outcome: 'accepted'; draftId: string; revision: number }
  | { outcome: 'conflict'; conflict: 'disabled' | 'epoch' | 'unknown_draft' | 'revision' | 'already_decided' | 'command_reused';
    draftId: string; revision: number | null };

const AGENT = new Set(['agent_unresolved', 'agent_unsupported', 'agent_unavailable', 'agents_unspecified',
  'dispatcher_needs_agent', 'agent_conflict']);
const PROJECT = new Set(['project_unresolved', 'project_ambiguous']);
const COMPUTER = new Set(['computer_unresolved', 'computer_ambiguous', 'computer_unbound']);
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

type EditConflict = Extract<EditResult, { outcome: 'conflict' }>['conflict'];

function check(state: VoiceInboxState, command: EditCommand, draft: StoredDraft | undefined): EditConflict | null {
  if (!state.source?.enabled) return 'disabled';
  if (command.epoch !== state.source.epoch) return 'epoch';
  if (!draft) return 'unknown_draft';
  if (SETTLED.has(draft.state) || draft.state === 'cancelled') return 'already_decided';
  return draft.revision === command.expectedRevision ? null : 'revision';
}

function apply(draft: StoredDraft, changes: EditCommand['changes'], now: number): void {
  const edited = new Set(draft.editedFields);
  let reasons = draft.reasons;
  if (changes.text !== undefined) { draft.text = changes.text; edited.add('text'); }
  if (changes.provider !== undefined) {
    draft.route = { ...draft.route, provider: changes.provider, agentVia: 'explicit' };
    delete draft.route.profile; delete draft.route.model; delete draft.route.effort;
    reasons = reasons.filter(reason => !AGENT.has(reason));
    edited.add('provider');
  }
  if (changes.computerId !== undefined) {
    draft.route = { ...draft.route, computerId: changes.computerId, computerVia: 'explicit' };
    delete draft.route.computerCandidates;
    reasons = reasons.filter(reason => !COMPUTER.has(reason));
    edited.add('computerId');
  }
  if (changes.model !== undefined) {
    if (changes.model === null) delete draft.route.model;
    else draft.route = { ...draft.route, model: changes.model, modelVia: 'explicit' };
    reasons = reasons.filter(reason => reason !== 'model_unavailable');
    edited.add('model');
  }
  if (changes.effort !== undefined) {
    if (changes.effort === null) delete draft.route.effort;
    else draft.route = { ...draft.route, effort: changes.effort };
    reasons = reasons.filter(reason => reason !== 'effort_unavailable');
    edited.add('effort');
  }
  if (changes.projectId !== undefined) {
    draft.route = { ...draft.route, projectId: changes.projectId, projectVia: 'explicit' };
    delete draft.route.projectCandidates;
    reasons = reasons.filter(reason => !PROJECT.has(reason));
    edited.add('projectId');
  }
  // A claim only the summary made runs once the person rewrote it and confirmed it themselves.
  const vouched = changes.confirmed && edited.has('text');
  if (changes.confirmed) {
    reasons = reasons.filter(reason => (BLOCKING.has(reason) && !(vouched && reason === 'unverified_note'))
      || SELECTION.has(reason));
  }
  Object.assign(draft, { reasons, editedFields: [...edited], revision: draft.revision + 1, updatedAt: now,
    state: settle({ withdrawn: false, reasons, kind: draft.kind, after: draft.after }) });
  draft.payloadDigest = payloadDigest(draft);
}

export function editDraft(state: VoiceInboxState, command: EditCommand, now: number): EditResult {
  const draft = state.drafts.find(item => item.id === command.draftId);
  const digest = sha(command.changes);
  const prior = state.decisions.find(item => item.commandId === command.commandId);
  if (prior) {
    const same = prior.action === 'edit' && prior.draftId === command.draftId && prior.peer === command.peer
      && prior.expectedRevision === command.expectedRevision && prior.payloadDigest === digest;
    if (!same) return { outcome: 'conflict', conflict: 'command_reused', draftId: command.draftId, revision: draft?.revision ?? null };
    return prior.outcome === 'accepted'
      ? { outcome: 'accepted', draftId: prior.draftId, revision: prior.expectedRevision + 1 }
      : { outcome: 'conflict', conflict: prior.conflict as EditConflict, draftId: prior.draftId, revision: draft?.revision ?? null };
  }
  const conflict = check(state, command, draft);
  state.decisions.push({ commandId: command.commandId, draftId: command.draftId, expectedRevision: command.expectedRevision,
    epoch: command.epoch, action: 'edit', peer: command.peer, payloadDigest: digest, at: now,
    outcome: conflict ? 'conflict' : 'accepted', ...(conflict ? { conflict } : {}) });
  if (conflict) return { outcome: 'conflict', conflict, draftId: command.draftId, revision: draft?.revision ?? null };
  apply(draft!, command.changes, now);
  return { outcome: 'accepted', draftId: draft!.id, revision: draft!.revision };
}
