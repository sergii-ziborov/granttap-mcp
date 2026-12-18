import { speakerStatus, type Segment, type SpeakerPolicy, type SpeakerStatus } from '../material';
import type { EventKind } from '../reconcile/block';
import { findAddress, handover, namedAgent, quotedRanges } from './address';
import { CANCEL, CANCEL_LEAD, CONSTRAINTS, type ConstraintTag, DEPENDENCY, END_OF_TASK, isAside, KINDS, LEAD_INS, POLICY,
  SUGGEST, type AgentKey } from './lexicon';
import { looseCommand, unterminated } from './loose';
import { fold, sentences, tokens, type Sentence, type Token } from './text';

export type Constraint = { tag: ConstraintTag; text: string };
export type ScanKind = EventKind | 'refused';

/**
 * A request, correction or withdrawal heard in the transcript itself, independently of what the summary
 * model claimed. `ref` and `after` are ordinals of earlier candidates in the same scan.
 */
export type ScanCandidate = {
  ordinal: number; kind: ScanKind; segmentIds: string[];
  span: { segmentId: string; start: number; end: number };
  speaker: SpeakerStatus; speakerLabel: string | null; startMs?: number;
  agentKey: AgentKey | null; spokenAgent: string | null;
  request: string; quote: string; constraints: Constraint[];
  ref: number | null; after: number[]; issues: string[];
};

type Place = { segment: Segment; index: number; status: SpeakerStatus; sentence: Sentence; quotes: Array<[number, number]> };
/** What a voice said just before a request ("Смотри, у нас есть Крабрикс…"): the request's background. */
type Background = { sentences: string[]; segmentIds: string[]; speaker: string | null; index: number };
/**
 * `loose`: the recording opened with the start phrase, so commands said freely count; `topic` is the agent
 * last named; `background` what the voice said since its last request, given to the next one.
 */
type Scan = { found: ScanCandidate[]; open: { candidate: ScanCandidate; segmentIndex: number } | null; loose: boolean;
  topic: { key: AgentKey; spoken: string; speaker: string | null } | null; background: Background | null };
type Recipient = { key: AgentKey | null; spoken: string | null; next: number };

const TASKS = new Set<ScanKind>(['new', 'continue', 'research', 'remember', 'suggest']);
/** Words that point back at what was just asked: "переотправить его". */
const BACK = new Set(['его', 'ее', 'их', 'него', 'нее', 'них', 'это', 'этого', 'його', 'її', 'їх', 'it', 'them']);
const BACKGROUND_SENTENCES = 3;
const STOP = new Set(['таки', 'всетаки', 'лучше', 'вместо', 'instead', 'rather', 'задачу', 'задача', 'задачи',
  'task', 'надо', 'нужно', 'пусть', 'потом', 'after', 'then', 'that', 'this', 'отмени', 'cancel', 'give']);

function stems(text: string): Set<string> {
  return new Set(fold(text).text.split(' ').filter(word => word.length >= 4 && !STOP.has(word))
    .map(word => word.slice(0, 5)));
}

/** Clause of the sentence around source offset `at`: the words a constraint is shown with. */
function clauseAt(text: string, at: number): string {
  const start = Math.max(text.lastIndexOf(',', at - 1), text.lastIndexOf(':', at - 1)) + 1;
  const comma = text.indexOf(',', at);
  return text.slice(start, comma === -1 ? text.length : comma).trim().replace(/[.!?…;]+$/u, '');
}

export function constraintsIn(text: string): Constraint[] {
  const folded = fold(text), hits: Array<{ at: number; tag: ConstraintTag }> = [];
  for (const [tag, pattern] of CONSTRAINTS) {
    const match = pattern.exec(folded.text);
    if (match && !hits.some(hit => hit.tag === tag)) hits.push({ at: match.index + match[1]!.length, tag });
  }
  return hits.sort((a, b) => a.at - b.at)
    .map(hit => ({ tag: hit.tag, text: clauseAt(text, folded.origin[hit.at] ?? 0) }));
}

function candidate(scan: Scan, place: Place, fields: Partial<ScanCandidate> & Pick<ScanCandidate, 'kind'>): ScanCandidate {
  const { segment, sentence } = place;
  const made: ScanCandidate = { ordinal: scan.found.length, segmentIds: [segment.id],
    span: { segmentId: segment.id, start: sentence.start, end: sentence.end },
    speaker: place.status, speakerLabel: segment.speaker, ...(segment.startMs === undefined ? {} : { startMs: segment.startMs }),
    agentKey: null, spokenAgent: null, request: sentence.text, quote: sentence.text, constraints: [],
    ref: null, after: [], issues: [], ...fields };
  scan.found.push(made);
  return made;
}

/** The one earlier request a correction is about: the only one, or the only one sharing its words. */
function reference(scan: Scan, place: Place, key: AgentKey | null): { ref: number | null; issues: string[] } {
  const withdrawn = new Set(scan.found.filter(item => item.kind === 'cancel').map(item => item.ref));
  const holder = new Map<number, AgentKey | null>();
  for (const item of scan.found) {
    if (TASKS.has(item.kind)) holder.set(item.ordinal, item.agentKey);
    else if (item.kind === 'amend' && item.ref !== null) holder.set(item.ref, item.agentKey);
  }
  const open = scan.found.filter(item => TASKS.has(item.kind) && !withdrawn.has(item.ordinal)
    && item.speakerLabel === place.segment.speaker && (key === null || holder.get(item.ordinal) === key));
  if (open.length === 0) return { ref: null, issues: ['unresolved_ref'] };
  if (open.length === 1) return { ref: open[0]!.ordinal, issues: [] };
  const words = stems(place.sentence.text);
  const sharing = open.filter(item => [...stems(item.request)].some(stem => words.has(stem)));
  return sharing.length === 1 ? { ref: sharing[0]!.ordinal, issues: [] } : { ref: null, issues: ['ambiguous_ref'] };
}

/** Background said in the same voice, in this line or the one before, and not yet given to a request. */
function takeBackground(scan: Scan, place: Place): Background | null {
  const background = scan.background;
  scan.background = null;
  return background && background.speaker === place.segment.speaker && background.index >= place.index - 1 ? background : null;
}

/** After the start phrase, a plain statement that names no agent and asks nothing is kept for the next request. */
function keepBackground(scan: Scan, place: Place, folded: string, named: boolean): void {
  const text = place.sentence.text.trim();
  if (!scan.loose || named || isAside(folded) || /[?？]\s*$/u.test(text) || CANCEL.test(folded) || folded.length === 0) return;
  const kept = scan.background?.speaker === place.segment.speaker && scan.background.index >= place.index - 1
    ? scan.background : { sentences: [], segmentIds: [], speaker: place.segment.speaker, index: place.index };
  kept.sentences = [...kept.sentences, text].slice(-BACKGROUND_SENTENCES);
  if (!kept.segmentIds.includes(place.segment.id)) kept.segmentIds.push(place.segment.id);
  kept.index = place.index;
  scan.background = kept;
}

function request(scan: Scan, place: Place, list: Token[], address: Recipient, issues: string[] = []): void {
  const text = place.sentence.text, from = list[address.next]?.start ?? text.length;
  const said = text.slice(from).replace(/^[\s,:;—–-]+/u, '');
  const background = said.length > 0 ? takeBackground(scan, place) : null;
  const remainder = background ? `${background.sentences.join(' ')} ${said}` : said;
  const folded = fold(remainder).text.split(' ').filter((word, index, all) =>
    !all.slice(0, index + 1).every(lead => LEAD_INS.has(lead))).join(' ');
  const kind = POLICY.test(fold(text).text) ? 'refused' : KINDS.find(([, pattern]) => pattern.test(folded))?.[0] ?? 'new';
  const prior = [...scan.found].reverse().find(item => ['new', 'continue', 'research'].includes(item.kind)
    && item.speakerLabel === place.segment.speaker);
  const after = prior && address.key !== 'both' && kind !== 'refused' && DEPENDENCY.test(folded) ? [prior.ordinal] : [];
  const made = candidate(scan, place, { kind, agentKey: address.key, spokenAgent: address.spoken,
    request: kind === 'refused' ? said : remainder, constraints: kind === 'refused' ? [] : constraintsIn(said), after, issues,
    ...(background && kind !== 'refused' ? { segmentIds: [...background.segmentIds.filter(id => id !== place.segment.id),
      place.segment.id] } : {}) });
  scan.open = kind === 'refused' ? null : { candidate: made, segmentIndex: place.index };
}

function followUp(scan: Scan, place: Place, folded: string): boolean {
  const open = scan.open;
  if (!open || open.candidate.speakerLabel !== place.segment.speaker || place.index > open.segmentIndex + 1) return false;
  const found = constraintsIn(place.sentence.text);
  const target = open.candidate;
  // After the start phrase a line that stopped mid-sentence goes on here, restrictions and all, and so does
  // one that points back at the request with its own words ("переотправить его") without starting a next step.
  const words = folded.split(' '), own = stems(target.request);
  const takesUp = words.some(word => BACK.has(word)) && [...stems(place.sentence.text)].some(stem => own.has(stem))
    && !DEPENDENCY.test(folded);
  const goesOn = scan.loose && (unterminated(target.request) || takesUp) && !CANCEL.test(folded);
  if (found.length === 0 && !goesOn && CANCEL.test(folded)) {
    candidate(scan, place, { kind: 'cancel', ref: target.ordinal });
    scan.open = null;
    return true;
  }
  if (isAside(folded)) return true;
  if (goesOn || (found.length === 0 && place.index === open.segmentIndex)) target.request = `${target.request} ${place.sentence.text}`;
  else if (found.length === 0) return false;
  for (const item of found) if (!target.constraints.some(known => known.tag === item.tag)) target.constraints.push(item);
  if (!target.segmentIds.includes(place.segment.id)) target.segmentIds.push(place.segment.id);
  open.segmentIndex = place.index;
  return true;
}

/** "Кодексу задачу отмени" / "Клод, отмени это": a withdrawal that names whose request it withdraws. */
function namedCancel(scan: Scan, place: Place, key: AgentKey, spoken: string): void {
  const { ref, issues } = reference(scan, place, key);
  if (ref !== null) candidate(scan, place, { kind: 'cancel', agentKey: key, spokenAgent: spoken, request: '', ref, issues });
  scan.open = null;
}

/** After the start phrase: a command said without an address goes to the agent this voice named last. */
function looseRequest(scan: Scan, place: Place, list: Token[], folded: string): boolean {
  const quoted = (token: Token) => place.quotes.some(([from, to]) => place.sentence.start + token.start > from
    && place.sentence.start + token.start < to);
  if (!scan.loose || CANCEL.test(folded) || isAside(folded) || !looseCommand(list, quoted)) return false;
  const topic = scan.topic?.speaker === place.segment.speaker ? scan.topic : null;
  request(scan, place, list, { key: topic?.key ?? null, spoken: topic?.spoken ?? null, next: 0 }, ['loose_wording']);
  return true;
}

function sentenceIn(scan: Scan, place: Place): void {
  const list = tokens(place.sentence.text), folded = fold(place.sentence.text).text;
  const offset = place.sentence.start;
  if (END_OF_TASK.test(folded)) { scan.open = null; scan.background = null; return; }
  const mentioned = scan.loose ? namedAgent(list, place.quotes, offset) : null;
  if (mentioned && mentioned.key !== 'granttap' && mentioned.key !== 'both') {
    scan.topic = { key: mentioned.key, spoken: mentioned.spoken, speaker: place.segment.speaker };
  }
  const address = findAddress(list, place.quotes, offset);
  const rest = address ? fold(list.slice(address.next).map(token => token.raw).join(' ')).text : '';
  if (address && CANCEL_LEAD.test(rest)) return namedCancel(scan, place, address.key, address.spoken);
  const named = !address && CANCEL.test(folded) ? namedAgent(list, place.quotes, offset) : null;
  if (named) return namedCancel(scan, place, named.key, named.spoken);
  const handed = address || CANCEL.test(folded) ? null : handover(list, folded, place.quotes, offset);
  if (handed) {
    const { ref, issues } = reference(scan, place, null);
    candidate(scan, place, { kind: 'amend', agentKey: handed.key, spokenAgent: handed.spoken, request: '', ref, issues });
    scan.open = null;
  } else if (address) request(scan, place, list, address);
  else if (SUGGEST.test(folded) && namedAgent(list, place.quotes, offset)) {
    const suggested = namedAgent(list, place.quotes, offset)!;
    candidate(scan, place, { kind: 'suggest', agentKey: suggested.key, spokenAgent: suggested.spoken });
    scan.open = null;
  } else if (!followUp(scan, place, folded) && !looseRequest(scan, place, list, folded)) {
    scan.open = null;
    keepBackground(scan, place, folded, mentioned !== null || namedAgent(list, place.quotes, offset) !== null);
  }
}

/**
 * Every request, handover, withdrawal and suggestion in the transcript, in the order spoken. `loose`: the
 * recording opened with the start phrase, so commands said freely count too, marked `loose_wording`.
 */
export function scanTranscript(segments: readonly Segment[], policy: SpeakerPolicy, options: { loose?: boolean } = {})
  : ScanCandidate[] {
  const scan: Scan = { found: [], open: null, loose: options.loose ?? false, topic: null, background: null };
  segments.forEach((segment, index) => {
    if (scan.open && scan.open.candidate.speakerLabel !== segment.speaker) scan.open = null;
    const status = speakerStatus(segment.speaker, policy), quotes = quotedRanges(segment.text);
    for (const sentence of sentences(segment.text)) sentenceIn(scan, { segment, index, status, sentence, quotes });
  });
  return scan.found;
}
