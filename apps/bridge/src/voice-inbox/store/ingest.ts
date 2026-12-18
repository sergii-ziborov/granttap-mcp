import { createHash, randomBytes } from 'node:crypto';
import { composeText, redact, type DraftState, type VoiceDraft } from '../drafts';
import type { AgentKey } from '../extraction/lexicon';
import { fold } from '../extraction/text';
import { routeFold, type RoutedDraft, type RoutedFold, type RoutingContext } from '../routing';
import { SETTLED, type StoredDraft, type StoredRoute, type VoiceInboxState } from './records';

export type IngestInput = { fileId: string; fold: RoutedFold; now: number; newId?: () => string };
export type IngestResult = { created: number; updated: number; missing: number };

const newDraftId = () => `vd_${randomBytes(8).toString('hex')}`;
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** The digest of exactly what a person approves: the text, where it goes, and what it waits for. */
export function payloadDigest(draft: Pick<StoredDraft, 'text' | 'kind' | 'route' | 'after'>): string {
  const { provider, profile, model, effort, projectId, computerId } = draft.route;
  return sha({ text: draft.text, kind: draft.kind, provider, profile, model, effort, projectId, computerId, after: draft.after });
}

function route(fresh: RoutedDraft): StoredRoute {
  return Object.fromEntries(Object.entries(fresh.route).filter(([, value]) => value !== undefined)) as StoredRoute;
}

function stems(text: string): Set<string> {
  return new Set(fold(text).text.split(' ').filter(word => word.length >= 4).map(word => word.slice(0, 5)));
}

/** How surely a stored card is the same request as a fresh one: shared segment, same words, or same moment and voice. */
function likeness(old: StoredDraft, fresh: RoutedDraft): number {
  const a = old.evidence.find(item => item.role === 'request'), b = fresh.evidence[0];
  if (!a || !b) return 0;
  if (a.segmentIds.some(id => b.segmentIds.includes(id))) return 3;
  const quote = redact(b.quote).text;
  if (a.quote.length > 0 && fold(a.quote).text === fold(quote).text) return 3;
  if (a.startMs === undefined || b.startMs === undefined || Math.abs(a.startMs - b.startMs) > 15_000) return 0;
  if (a.speakerLabel !== b.speakerLabel) return 0;
  const left = stems(a.quote), right = stems(quote), shared = [...left].filter(stem => right.has(stem)).length;
  return shared / Math.max(1, Math.min(left.size, right.size)) >= 0.5 ? 2 : 0;
}

function stored(fresh: RoutedDraft, id: string, fileId: string, ids: Map<string, string>, now: number): StoredDraft {
  const request = redact(fresh.request), result = fresh.result === null ? null : redact(fresh.result);
  const constraints = fresh.constraints.map(item => ({ tag: item.tag, text: redact(item.text).text }));
  const text = composeText({ request: request.text, result: result?.text ?? null, constraints });
  const reasons = [...fresh.reasons];
  if (request.redacted || result?.redacted) reasons.push('secret_redacted');
  const draft: StoredDraft = { id, fileId, revision: 1, group: ids.get(fresh.group) ?? id, kind: fresh.kind,
    state: reasons.includes('secret_redacted') && ['ready', 'waiting'].includes(fresh.state) ? 'needs_review' : fresh.state,
    spokenAgent: fresh.spokenAgent, spokenProject: fresh.spokenProject, agentKey: fresh.agentKey,
    request: request.text, result: result?.text ?? null, due: fresh.due, constraints,
    after: fresh.after.map(key => ids.get(key)!).filter(Boolean),
    evidence: fresh.evidence.map(item => ({ role: item.role, quote: redact(item.quote).text, segmentIds: item.segmentIds,
      ...(item.startMs === undefined ? {} : { startMs: item.startMs }), timeExact: item.timeExact, speakerLabel: item.speakerLabel })),
    reasons, route: route(fresh), editedFields: [], text, payloadDigest: '', sourceDigest: '',
    sourceStatus: 'current', createdAt: now, updatedAt: now };
  draft.payloadDigest = payloadDigest(draft);
  draft.sourceDigest = sha({ digest: draft.payloadDigest, state: draft.state, reasons: draft.reasons });
  return draft;
}

/** A settled card: never revived. A withdrawal still stops an operation that has not left. */
function settledUpdate(state: VoiceInboxState, old: StoredDraft, next: StoredDraft, now: number): boolean {
  if (next.sourceDigest === old.sourceDigest) return false;
  const reserved = state.outbox.find(entry => entry.draftId === old.id && entry.status === 'reserved');
  if (next.state === 'cancelled' && reserved) {
    reserved.status = 'cancelled'; reserved.updatedAt = now;
    Object.assign(old, { state: 'cancelled', revision: old.revision + 1, reasons: [...old.reasons, 'withdrawn_in_source'] });
  } else if (next.state === 'cancelled' && !old.reasons.includes('withdrawn_after_send')) old.reasons.push('withdrawn_after_send');
  old.sourceStatus = 'changed'; old.sourceDigest = next.sourceDigest; old.updatedAt = now;
  return true;
}

function pendingUpdate(old: StoredDraft, next: StoredDraft, now: number): boolean {
  old.evidence = next.evidence;
  if (next.sourceDigest === old.sourceDigest) return false;
  if (old.editedFields.length > 0 && next.state !== 'cancelled') {
    if (!old.reasons.includes('source_changed')) old.reasons.push('source_changed');
    old.state = 'needs_review';
  } else {
    const keep = old.state === 'later' && next.state !== 'cancelled';
    Object.assign(old, { ...next, id: old.id, createdAt: old.createdAt, state: keep ? 'later' : next.state });
  }
  Object.assign(old, { revision: old.revision + 1, sourceDigest: next.sourceDigest, sourceStatus: 'current', updatedAt: now });
  return true;
}

/** Stores one recording's routed drafts, matching each to the card it already has so no request appears twice. */
export function ingestDrafts(state: VoiceInboxState, input: IngestInput): IngestResult {
  const existing = state.drafts.filter(draft => draft.fileId === input.fileId);
  const matched = new Map<string, StoredDraft>(), ids = new Map<string, string>(), claimed = new Set<string>();
  for (const fresh of input.fold.drafts) {
    const scored = existing.filter(old => !claimed.has(old.id)).map(old => ({ old, score: likeness(old, fresh) }))
      .filter(item => item.score > 0).sort((a, b) => b.score - a.score);
    const best = scored[0];
    if (best && scored[1]?.score !== best.score) { matched.set(fresh.key, best.old); claimed.add(best.old.id); }
    ids.set(fresh.key, best && matched.has(fresh.key) ? best.old.id : (input.newId ?? newDraftId)());
  }
  const result: IngestResult = { created: 0, updated: 0, missing: 0 };
  for (const fresh of input.fold.drafts) {
    const next = stored(fresh, ids.get(fresh.key)!, input.fileId, ids, input.now);
    const old = matched.get(fresh.key);
    if (!old) { state.drafts.push(next); result.created += 1; continue; }
    const changed = SETTLED.has(old.state) ? settledUpdate(state, old, next, input.now) : pendingUpdate(old, next, input.now);
    if (changed) result.updated += 1;
  }
  for (const old of existing) {
    if (claimed.has(old.id) || SETTLED.has(old.state) || old.state === 'cancelled' || old.sourceStatus === 'missing') continue;
    Object.assign(old, { sourceStatus: 'missing', state: 'needs_review', revision: old.revision + 1, updatedAt: input.now,
      reasons: [...old.reasons, 'missing_in_source'] });
    result.missing += 1;
  }
  return result;
}

/** Cards the owner has not decided or changed by hand: what a change of settings may route again. */
const reroutable = (draft: StoredDraft) => !SETTLED.has(draft.state) && draft.state !== 'cancelled'
  && draft.editedFields.length === 0;

function asDraft(draft: StoredDraft): VoiceDraft {
  return { key: draft.id, group: draft.group, revision: draft.revision, kind: draft.kind, speaker: 'owner',
    spokenAgent: draft.spokenAgent, agentKey: draft.agentKey as AgentKey | null, spokenProject: draft.spokenProject,
    request: draft.request, result: draft.result, due: draft.due, constraints: draft.constraints, after: draft.after,
    evidence: draft.evidence.map(item => ({ finding: '', ...item })), withdrawn: false,
    state: draft.state as DraftState, reasons: [...draft.reasons] };
}

/** What a card that may not change already goes to, so a later step routed again follows it. */
function chosen(draft: StoredDraft): NonNullable<RoutingContext['choices']>[string] {
  const { provider, profile, model, effort, projectId, computerId } = draft.route;
  return { ...(provider ? { agent: { provider, ...(profile ? { profile } : {}), ...(model ? { model } : {}),
    ...(effort ? { effort } : {}) } } : {}), ...(projectId ? { projectId } : {}), ...(computerId ? { computerId } : {}) };
}

/**
 * Routes again the cards still waiting on the owner after the routing settings changed, as a fresh read of
 * the recording would: cards read before the owner's device sent its Projects and computers get them. A card
 * the owner changed by hand or decided keeps what they chose, and a postponed card stays postponed. Returns the
 * ids of the cards that changed.
 */
export function rerouteDrafts(state: VoiceInboxState, context: RoutingContext, now: number): string[] {
  const files = new Map<string, StoredDraft[]>();
  for (const draft of state.drafts) files.set(draft.fileId, [...files.get(draft.fileId) ?? [], draft]);
  const changed: string[] = [];
  for (const drafts of files.values()) {
    if (!drafts.some(reroutable)) continue;
    const choices = Object.fromEntries(drafts.filter(draft => !reroutable(draft)).map(draft => [draft.id, chosen(draft)]));
    const routed = routeFold({ drafts: drafts.map(asDraft), excluded: [] }, { ...context, choices }).drafts;
    drafts.forEach((old, index) => {
      const fresh = routed[index]!;
      if (!reroutable(old)) return;
      const next = route(fresh);
      const state = old.state === 'later' ? 'later' : fresh.state as StoredDraft['state'];
      if (sha([old.route, old.reasons, old.state]) === sha([next, fresh.reasons, state])) return;
      Object.assign(old, { route: next, reasons: fresh.reasons, state, revision: old.revision + 1, updatedAt: now });
      old.payloadDigest = payloadDigest(old);
      old.sourceDigest = sha({ digest: old.payloadDigest, state: fresh.state, reasons: old.reasons });
      changed.push(old.id);
    });
  }
  return changed;
}
