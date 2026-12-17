import { randomBytes } from 'node:crypto';
import { SETTLED, type Decision, type Outbox, type VoiceInboxState } from './records';

/**
 * A person's Run, Reject or Later from any of their devices. `payloadDigest` is the digest of the card
 * they saw; `expectedRevision` and `epoch` make it a compare-and-swap, so a stale screen never decides.
 */
export type DecideCommand = Pick<Decision, 'commandId' | 'draftId' | 'expectedRevision' | 'epoch' | 'payloadDigest'
  | 'peer'> & { action: 'run' | 'reject' | 'later' };
export type Conflict = 'revision' | 'epoch' | 'payload' | 'not_runnable' | 'already_decided' | 'command_reused'
  | 'unknown_draft' | 'waiting_for_dependency' | 'disabled';
export type DecideResult =
  | { outcome: 'accepted'; draftId: string; revision: number; operationId?: string }
  | { outcome: 'conflict'; conflict: Conflict; draftId: string; revision: number | null };

const newOperationId = () => `vo_${randomBytes(16).toString('hex')}`;

function answer(state: VoiceInboxState, decision: Decision): DecideResult {
  const draft = state.drafts.find(item => item.id === decision.draftId);
  return decision.outcome === 'accepted'
    ? { outcome: 'accepted', draftId: decision.draftId, revision: decision.expectedRevision,
      ...(decision.operationId ? { operationId: decision.operationId } : {}) }
    : { outcome: 'conflict', conflict: decision.conflict as Conflict, draftId: decision.draftId, revision: draft?.revision ?? null };
}

function check(state: VoiceInboxState, command: DecideCommand): Conflict | null {
  if (!state.source?.enabled) return 'disabled';
  if (command.epoch !== state.source.epoch) return 'epoch';
  const draft = state.drafts.find(item => item.id === command.draftId);
  if (!draft) return 'unknown_draft';
  if (draft.revision !== command.expectedRevision) return 'revision';
  if (draft.payloadDigest !== command.payloadDigest) return 'payload';
  if (SETTLED.has(draft.state)) return 'already_decided';
  if (command.action !== 'run') return null;
  if (draft.state === 'waiting') return 'waiting_for_dependency';
  const runnable = (draft.state === 'ready' || draft.state === 'later') && draft.reasons.length === 0 && draft.after.length === 0;
  return runnable ? null : 'not_runnable';
}

/** Records the decision and, for Run, exactly one outbox operation, in the same state change. */
export function decide(state: VoiceInboxState, command: DecideCommand, now: number,
  operationId: () => string = newOperationId): DecideResult {
  const prior = state.decisions.find(item => item.commandId === command.commandId);
  if (prior) {
    const same = prior.draftId === command.draftId && prior.expectedRevision === command.expectedRevision
      && prior.action === command.action && prior.payloadDigest === command.payloadDigest && prior.peer === command.peer;
    if (same) return answer(state, prior);
    const draft = state.drafts.find(item => item.id === command.draftId);
    return { outcome: 'conflict', conflict: 'command_reused', draftId: command.draftId, revision: draft?.revision ?? null };
  }
  const conflict = check(state, command);
  const decision: Decision = { ...command, at: now, outcome: conflict ? 'conflict' : 'accepted',
    ...(conflict ? { conflict } : {}) };
  if (!conflict) {
    const draft = state.drafts.find(item => item.id === command.draftId)!;
    if (command.action === 'run') {
      decision.operationId = operationId();
      state.outbox.push({ operationId: decision.operationId, draftId: draft.id, revision: draft.revision,
        payloadDigest: draft.payloadDigest, text: draft.text, route: draft.route, status: 'reserved', attempts: 0, updatedAt: now });
    }
    draft.state = command.action === 'run' ? 'approved' : command.action === 'reject' ? 'rejected' : 'later';
    draft.updatedAt = now;
  }
  state.decisions.push(decision);
  return answer(state, decision);
}

const draftOf = (state: VoiceInboxState, entry: Outbox) => state.drafts.find(item => item.id === entry.draftId);

/** Marks an operation as leaving before anything goes on the network. A reserved one is claimed once. */
export function claimDispatch(state: VoiceInboxState, operationId: string, now: number): Outbox | null {
  const entry = state.outbox.find(item => item.operationId === operationId);
  if (!entry || entry.status !== 'reserved') return null;
  Object.assign(entry, { status: 'dispatching', attempts: entry.attempts + 1, updatedAt: now });
  const draft = draftOf(state, entry);
  if (draft) Object.assign(draft, { state: 'dispatching', updatedAt: now });
  return entry;
}

export type DispatchOutcome = { status: 'sent'; messageId: string; receiptRef?: string }
  | { status: 'failed'; code: string; retryable: boolean };

/** A retryable failure keeps the same operation id for the next attempt; a refusal returns the card to the person. */
export function settleDispatch(state: VoiceInboxState, operationId: string, outcome: DispatchOutcome, now: number): void {
  const entry = state.outbox.find(item => item.operationId === operationId);
  if (!entry || entry.status !== 'dispatching') return;
  const draft = draftOf(state, entry);
  if (outcome.status === 'sent') {
    Object.assign(entry, { status: 'sent', messageId: outcome.messageId, updatedAt: now,
      ...(outcome.receiptRef ? { receiptRef: outcome.receiptRef } : {}) });
    if (draft) Object.assign(draft, { state: 'sent', updatedAt: now });
  } else if (outcome.retryable) {
    Object.assign(entry, { status: 'reserved', lastErrorCode: outcome.code, updatedAt: now });
    if (draft) Object.assign(draft, { state: 'approved', updatedAt: now });
  } else {
    Object.assign(entry, { status: 'failed', lastErrorCode: outcome.code, updatedAt: now });
    if (draft) Object.assign(draft, { state: 'needs_review', reasons: [...draft.reasons, 'delivery_failed'], updatedAt: now });
  }
}

/** After a restart, an operation that may already have left is unknown: a person reconciles it, nothing resends it. */
export function recoverOutbox(state: VoiceInboxState, now: number): number {
  let count = 0;
  for (const entry of state.outbox) {
    if (entry.status !== 'dispatching') continue;
    Object.assign(entry, { status: 'unknown', updatedAt: now });
    const draft = draftOf(state, entry);
    if (draft) Object.assign(draft, { state: 'unknown', updatedAt: now });
    count += 1;
  }
  return count;
}
