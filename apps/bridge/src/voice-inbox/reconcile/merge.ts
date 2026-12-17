import type { Segment, SpeakerPolicy, SpeakerStatus } from '../material';
import { speakerStatus } from '../material';
import { agentAt, type AgentKey } from '../extraction/lexicon';
import { constraintsIn, type Constraint, type ScanCandidate, type ScanKind } from '../extraction/scan';
import { tokens } from '../extraction/text';
import type { TaskEvent } from './block';
import { anchorQuote, type Anchor } from './evidence';

export type FindingSource = 'template' | 'transcript';

/**
 * One request, correction or withdrawal after the summary's claims and the transcript were compared. The
 * transcript decides who spoke, what was said and which restrictions were heard; the template may add the
 * project, a cleaner wording of the request and the expected result. `issues` say why a person must look.
 */
export type Finding = {
  key: string; kind: ScanKind; sources: FindingSource[];
  speaker: SpeakerStatus; speakerLabel: string | null;
  segmentIds: string[]; startMs?: number; timeExact: boolean;
  agentKey: AgentKey | null; spokenAgent: string | null; spokenProject: string | null;
  request: string; result: string | null; due: string | null;
  quote: string; constraints: Constraint[];
  ref: string | null; after: string[]; issues: string[];
};

type Draft = Omit<Finding, 'key' | 'ref' | 'after'> & {
  position: number; ordinal: number | null; eventId: string | null;
  scanRef: number | null; scanAfter: number[]; eventRef: string | null; eventAfter: string[];
};

const REFINES = new Set<ScanKind>(['research', 'continue', 'remember', 'suggest']);

export function agentOf(spoken: string | null): AgentKey | null {
  const list = tokens(spoken ?? '');
  return list.length > 0 ? agentAt(list, 0)?.key ?? null : null;
}

function union(heard: Constraint[], claimed: string[]): { constraints: Constraint[]; restored: boolean } {
  const fromNote = claimed.map(text => constraintsIn(text)[0] ?? { tag: 'other' as const, text });
  const constraints = [...heard];
  for (const item of fromNote) {
    if (!constraints.some(known => known.tag === item.tag && (item.tag !== 'other' || known.text === item.text))) {
      constraints.push(item);
    }
  }
  return { constraints, restored: heard.some(item => !fromNote.some(claim => claim.tag === item.tag)) };
}

function fromScan(scan: ScanCandidate, position: number): Draft {
  return { kind: scan.kind, sources: ['transcript'], speaker: scan.speaker, speakerLabel: scan.speakerLabel,
    segmentIds: [...scan.segmentIds], ...(scan.startMs === undefined ? {} : { startMs: scan.startMs }),
    timeExact: scan.startMs !== undefined, agentKey: scan.agentKey, spokenAgent: scan.spokenAgent,
    spokenProject: null, request: scan.request, result: null, due: null, quote: scan.quote,
    constraints: [...scan.constraints], issues: [...scan.issues], position, ordinal: scan.ordinal, eventId: null,
    scanRef: scan.ref, scanAfter: scan.after, eventRef: null, eventAfter: [] };
}

function withEvent(draft: Draft, event: TaskEvent): Draft {
  const merged = union(draft.constraints, event.constraints);
  const claimed = agentOf(event.agent);
  const issues = [...draft.issues];
  if (merged.restored) issues.push('constraint_restored');
  if (claimed && draft.agentKey && claimed !== draft.agentKey) issues.push('agent_conflict');
  const refined = draft.kind === 'new' && REFINES.has(event.kind);
  if (event.kind !== draft.kind && !refined) issues.push('kind_conflict');
  return { ...draft, sources: ['template', 'transcript'], kind: refined ? event.kind : draft.kind,
    request: event.request ?? draft.request, spokenProject: event.project, result: event.result, due: event.due,
    constraints: merged.constraints, issues, eventId: event.id, eventRef: event.ref, eventAfter: event.after };
}

function fromEvent(event: TaskEvent, anchor: Anchor | null, segments: readonly Segment[], policy: SpeakerPolicy): Draft {
  const found = anchor?.status === 'found' ? anchor : null;
  const segment = found ? segments[found.segmentIndex]! : null;
  const issue = anchor === null ? 'unverified_note' : found ? 'not_heard_in_transcript'
    : anchor.status === 'ambiguous' ? 'ambiguous_quote' : 'quote_not_found';
  return { kind: event.kind, sources: ['template'], speaker: segment ? speakerStatus(segment.speaker, policy) : 'unlabeled',
    speakerLabel: segment?.speaker ?? null, segmentIds: found ? found.segmentIds : [],
    ...(segment?.startMs === undefined ? {} : { startMs: segment.startMs }), timeExact: segment?.startMs !== undefined,
    agentKey: agentOf(event.agent), spokenAgent: event.agent, spokenProject: event.project,
    request: event.request ?? '', result: event.result, due: event.due,
    quote: segment ? segment.text.slice(found!.start, found!.end) : event.quote ?? '',
    constraints: union([], event.constraints).constraints, issues: [issue],
    position: found ? found.segmentIndex * 1e6 + found.start : Number.MAX_SAFE_INTEGER, ordinal: null,
    eventId: event.id, scanRef: null, scanAfter: [], eventRef: event.ref, eventAfter: event.after };
}

function overlaps(anchor: Extract<Anchor, { status: 'found' }>, scan: ScanCandidate): boolean {
  return anchor.segmentIds[0] === scan.span.segmentId && anchor.start < scan.span.end && anchor.end > scan.span.start;
}

function link(drafts: Draft[]): Finding[] {
  const ordered = drafts.map((draft, order) => ({ draft, order }))
    .sort((a, b) => a.draft.position - b.draft.position || a.order - b.order).map(item => item.draft);
  const byOrdinal = new Map<number, string>(), byEvent = new Map<string, string>();
  ordered.forEach((draft, index) => {
    const key = `f${index + 1}`;
    if (draft.ordinal !== null) byOrdinal.set(draft.ordinal, key);
    if (draft.eventId !== null) byEvent.set(draft.eventId, key);
  });
  return ordered.map((draft, index) => {
    const { position: _p, ordinal: _o, eventId: _e, scanRef, scanAfter, eventRef, eventAfter, ...rest } = draft;
    const issues = [...rest.issues];
    const heard = scanRef === null ? null : byOrdinal.get(scanRef) ?? null;
    const claimed = eventRef === null ? null : byEvent.get(eventRef) ?? null;
    if (eventRef !== null && heard !== null && claimed !== heard) issues.push('ref_conflict');
    if (eventRef !== null && heard === null && claimed === null) issues.push('unresolved_ref');
    const after = [...new Set([...scanAfter.map(item => byOrdinal.get(item)), ...eventAfter.map(item => byEvent.get(item))])]
      .filter((key): key is string => key !== undefined);
    if (eventAfter.some(item => !byEvent.has(item))) issues.push('unresolved_dependency');
    return { key: `f${index + 1}`, ...rest, ref: heard ?? claimed, after, issues };
  });
}

/** Compares the summary's events with what the transcript scan heard; `events` is null without a valid block. */
export function reconcile(events: TaskEvent[] | null, heard: ScanCandidate[], segments: readonly Segment[] | null,
  policy: SpeakerPolicy): Finding[] {
  const position = (scan: ScanCandidate) =>
    (segments ?? []).findIndex(segment => segment.id === scan.span.segmentId) * 1e6 + scan.span.start;
  const drafts = heard.map(scan => fromScan(scan, position(scan)));
  for (const event of events ?? []) {
    const anchor = segments === null ? null : event.quote === null ? { status: 'missing' as const }
      : anchorQuote(event.quote, segments, event.at);
    const match = anchor?.status === 'found'
      ? drafts.findIndex(draft => draft.eventId === null && draft.ordinal !== null && overlaps(anchor, heard[draft.ordinal]!))
      : -1;
    if (match === -1) drafts.push(fromEvent(event, anchor, segments ?? [], policy));
    else drafts[match] = withEvent(drafts[match]!, event);
  }
  if (events !== null && segments !== null) {
    for (const draft of drafts) if (draft.eventId === null) draft.issues.push('missed_by_template');
  }
  return link(drafts);
}
