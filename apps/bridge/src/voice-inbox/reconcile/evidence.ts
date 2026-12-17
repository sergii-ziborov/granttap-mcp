import type { Segment } from '../material';
import { fold, wholeWordMatches } from '../extraction/text';

/** Where a summary's quote stands in the transcript, in the original words. Offsets are in the first segment. */
export type Anchor =
  | { status: 'found'; segmentIds: string[]; start: number; end: number; segmentIndex: number }
  | { status: 'missing' }
  | { status: 'ambiguous' };

/** A time hint picks a repeated quote only when exactly one copy starts this close to it. */
const HINT_WINDOW_MS = 20_000;

type Index = { text: string; segment: number[]; offset: number[] };

/** The whole transcript folded into one text, each character traced to its segment and source offset. */
function index(segments: readonly Segment[]): Index {
  const built: Index = { text: '', segment: [], offset: [] };
  segments.forEach((item, at) => {
    const folded = fold(item.text);
    if (folded.text.length === 0) return;
    if (built.text.length > 0) { built.text += ' '; built.segment.push(at); built.offset.push(0); }
    built.text += folded.text;
    for (let char = 0; char < folded.text.length; char += 1) {
      built.segment.push(at); built.offset.push(folded.origin[char]!);
    }
  });
  return built;
}

function place(built: Index, segments: readonly Segment[], from: number, length: number): Anchor {
  const first = built.segment[from]!, last = built.segment[from + length - 1]!;
  const ids: string[] = [];
  for (let at = first; at <= last; at += 1) {
    if (segments[at]!.speaker !== segments[first]!.speaker) return { status: 'missing' };
    ids.push(segments[at]!.id);
  }
  const end = first === last ? built.offset[from + length - 1]! + 1 : segments[first]!.text.length;
  return { status: 'found', segmentIds: ids, start: built.offset[from]!, end, segmentIndex: first };
}

export function anchorQuote(quote: string, segments: readonly Segment[], atSeconds?: number | null): Anchor {
  const needle = fold(quote.replace(/(\.\.\.|…)\s*$/u, '')).text;
  if (needle.length === 0) return { status: 'missing' };
  const built = index(segments);
  const anchors = wholeWordMatches({ text: built.text, origin: [] }, needle)
    .map(at => place(built, segments, at, needle.length))
    .filter((anchor): anchor is Extract<Anchor, { status: 'found' }> => anchor.status === 'found');
  if (anchors.length === 1) return anchors[0]!;
  if (anchors.length === 0) return { status: 'missing' };
  if (atSeconds === undefined || atSeconds === null) return { status: 'ambiguous' };
  const near = anchors.filter(anchor => {
    const start = segments[anchor.segmentIndex]!.startMs;
    return start !== undefined && Math.abs(start - atSeconds * 1000) <= HINT_WINDOW_MS;
  });
  return near.length === 1 ? near[0]! : { status: 'ambiguous' };
}
