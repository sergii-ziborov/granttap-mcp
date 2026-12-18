import type { VoiceCard } from '../../../../../packages/protocol/schema';
import { SETTLED, type StoredDraft, type VoiceInboxState } from '../store';

/** Cards that left the person's hands long ago are not listed again, even on request. */
const SETTLED_KEPT_MS = 7 * 86_400_000;
/** One answer stays well inside a relay frame; the rest comes with the next page. */
const PAGE_BYTES = 52_000, PAGE_CARDS = 40;

/** A stored draft as the owner's devices see it: the exact outgoing text, short quotes, no meeting text. */
export function toCard(draft: StoredDraft): VoiceCard {
  const route = draft.route;
  return {
    id: draft.id, fileId: draft.fileId, revision: draft.revision, group: draft.group, kind: draft.kind, state: draft.state,
    ...(route.provider ? { provider: route.provider } : {}), ...(route.projectId ? { projectId: route.projectId } : {}),
    ...(route.projectCandidates?.length ? { projectCandidates: route.projectCandidates } : {}),
    ...(route.computerId ? { computerId: route.computerId } : {}),
    ...(route.computerCandidates?.length ? { computerCandidates: route.computerCandidates } : {}),
    ...(route.model ? { model: route.model } : {}), ...(route.effort ? { effort: route.effort } : {}),
    ...(!route.provider && draft.spokenAgent ? { spokenAgent: draft.spokenAgent.slice(0, 200) } : {}),
    text: draft.text, constraints: draft.constraints.map(item => item.tag), after: draft.after,
    reasons: draft.reasons.filter(reason => /^[a-z][a-z_]{0,59}$/u.test(reason)),
    evidence: draft.evidence.slice(0, 20).map(item => ({ role: item.role, quote: item.quote.slice(0, 600),
      ...(item.startMs === undefined ? {} : { startMs: item.startMs }), timeExact: item.timeExact })),
    payloadDigest: draft.payloadDigest, sourceStatus: draft.sourceStatus, updatedAt: draft.updatedAt,
  };
}

/** Cards waiting for the person, newest first; settled ones from the last week too when asked. */
export function listCards(state: VoiceInboxState,
  input: { includeSettled?: boolean; cursor?: string; since?: number; limit?: number }, now: number)
  : { cards: VoiceCard[]; nextCursor?: string } {
  // Changed after a device's marker: settled ones too, so the device drops them from what waits.
  const shown = state.drafts.filter(draft => input.since !== undefined ? draft.updatedAt > input.since
    : !SETTLED.has(draft.state) && draft.state !== 'cancelled'
      || (input.includeSettled === true && now - draft.updatedAt < SETTLED_KEPT_MS))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  const start = Math.max(0, Number.parseInt(input.cursor ?? '0', 10) || 0);
  const cards: VoiceCard[] = [];
  let bytes = 0, at = start;
  const most = Math.min(PAGE_CARDS, input.limit ?? PAGE_CARDS);
  for (; at < shown.length && cards.length < most; at += 1) {
    const card = toCard(shown[at]!), size = Buffer.byteLength(JSON.stringify(card));
    if (cards.length > 0 && bytes + size > PAGE_BYTES) break;
    cards.push(card);
    bytes += size;
  }
  return { cards, ...(at < shown.length && input.limit === undefined ? { nextCursor: String(at) } : {}) };
}

/** How many cards wait for the person. */
export const pendingCount = (state: VoiceInboxState) =>
  state.drafts.filter(draft => !SETTLED.has(draft.state) && !['cancelled', 'later'].includes(draft.state)).length;
