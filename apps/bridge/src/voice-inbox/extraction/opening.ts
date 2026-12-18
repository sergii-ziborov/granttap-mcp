import type { RecordingMaterial, Segment } from '../material';
import { fold } from './text';

/**
 * The start phrase: a recording is read for tasks only when its first words say so, so an ordinary
 * meeting is never read past its opening. Speech recognition mangles names ("Грант тап", "Гранд тэп"),
 * so a phrase is compared letters only, ignoring spaces and punctuation, with a few letters' slack.
 * The phrase is a switch, not a request: it is cut out before the recording is read for tasks.
 */
/**
 * Start phrases that also name the agent the tasks are for. The phrase is still cut out, but the agent's name
 * takes its place, so the card goes to that agent even when the recorder misheard it ("Задача для флора").
 */
const AGENT_PHRASES: ReadonlyArray<readonly [phrase: string, address: string]> = [['Задача для Клода', 'Клод'],
  ['Задача для Кодекса', 'Кодекс'], ['Задача для Курсора', 'Курсор'], ['Задача для Грока', 'Грок'],
  ['Task for Claude', 'Claude'], ['Task for Codex', 'Codex'], ['Task for Cursor', 'Cursor'], ['Task for Grok', 'Grok']];

export const DEFAULT_START_PHRASES: readonly string[] = ['ГрантТап, задачи', 'GrantTap, задачи', 'Задачи для агентов',
  'GrantTap, tasks', 'Tasks for agents', ...AGENT_PHRASES.map(([phrase]) => phrase)];

/** The opening runs this long from the first words; without times, it is this many lines. */
export const OPENING_WINDOW_MS = 30_000;
export const OPENING_LINES = 5;
const MIN_LETTERS = 6;
/** Letters of the opening compared at most: half a minute of speech is far less. */
const MAX_OPENING_LETTERS = 2_000;
/** One wrong, missing or extra letter is forgiven per this many letters of the phrase. */
const LETTERS_PER_SLIP = 6;

export type OpeningVerdict = 'found' | 'absent' | 'undecided';
/** Where the phrase was heard: a character span of each opening line it covers. */
type Cut = Map<Segment, { start: number; end: number }>;

const compact = (text: string) => fold(text).text.replaceAll(' ', '');
const ADDRESS = new Map(AGENT_PHRASES.map(([phrase, address]) => [compact(phrase), address]));

export function startPhraseProblem(phrase: string): string | null {
  return compact(phrase).length < MIN_LETTERS ? `a start phrase needs at least ${MIN_LETTERS} letters` : null;
}

/** The part of `text` that takes the fewest edits to become `pattern`: its edits, start and end. */
function nearest(pattern: string, text: string): { cost: number; start: number; end: number } {
  let cost = new Array<number>(text.length + 1).fill(0), from = Array.from({ length: text.length + 1 }, (_, column) => column);
  for (let row = 1; row <= pattern.length; row += 1) {
    const nextCost = [row], nextFrom = [0];
    for (let column = 1; column <= text.length; column += 1) {
      const options: Array<[number, number]> = [[cost[column - 1]! + (pattern[row - 1] === text[column - 1] ? 0 : 1), from[column - 1]!],
        [cost[column]! + 1, from[column]!], [nextCost[column - 1]! + 1, nextFrom[column - 1]!]];
      const best = options.reduce((left, right) => (right[0] < left[0] ? right : left));
      nextCost.push(best[0]); nextFrom.push(best[1]);
    }
    cost = nextCost; from = nextFrom;
  }
  const end = cost.indexOf(Math.min(...cost));
  return { cost: cost[end]!, start: from[end]!, end };
}

/** The opening lines, and whether everything that belongs to the opening is already among them. */
function opening(segments: Segment[]): { lines: Segment[]; whole: boolean } {
  const first = segments[0]?.startMs;
  if (first === undefined) return { lines: segments.slice(0, OPENING_LINES), whole: segments.length >= OPENING_LINES };
  const end = first + OPENING_WINDOW_MS;
  const lines = segments.filter(item => (item.startMs ?? end) < end);
  return { lines, whole: lines.length < segments.length };
}

const isLetter = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);

/** The phrase heard closest in the opening, where it was heard, and the agent it names, if any. */
function find(lines: Segment[], phrases: readonly string[]): { cut: Cut; address: string | null } | null {
  let heard = '';
  const origin: Array<[Segment, number]> = [];
  for (const line of lines) {
    const folded = fold(line.text);
    for (let at = 0; at < folded.text.length && heard.length < MAX_OPENING_LETTERS; at += 1) {
      if (folded.text[at] !== ' ') { heard += folded.text[at]; origin.push([line, folded.origin[at]!]); }
    }
  }
  let best: { wanted: string; match: ReturnType<typeof nearest> } | null = null;
  for (const phrase of phrases) {
    const wanted = compact(phrase);
    if (wanted.length < MIN_LETTERS) continue;
    const match = nearest(wanted, heard);
    if (match.cost > Math.floor(wanted.length / LETTERS_PER_SLIP) || match.end === match.start) continue;
    // A name heard only as the start of a longer word is another word: "для кома(нды)" is not "для Клода".
    const [line, at] = origin[match.end - 1]!;
    if (ADDRESS.has(wanted) && isLetter(line.text[at + 1])) continue;
    if (!best || match.cost < best.match.cost) best = { wanted, match };
  }
  if (!best) return null;
  const cut: Cut = new Map();
  for (const [line, at] of origin.slice(best.match.start, best.match.end)) {
    const span = cut.get(line);
    cut.set(line, { start: Math.min(span?.start ?? at, at), end: Math.max(span?.end ?? at + 1, at + 1) });
  }
  for (const [line, span] of cut) {
    const text = line.text;
    while (isLetter(text[span.start - 1])) span.start -= 1;
    while (isLetter(text[span.end])) span.end += 1;
  }
  return { cut, address: ADDRESS.get(best.wanted) ?? null };
}

/**
 * Whether the recording opens with one of `phrases`. `complete` says no line follows `segments`; until the
 * opening is whole and the phrase is still not heard, the answer is `undecided`. No phrase: every recording opens.
 */
export function openingVerdict(segments: Segment[], complete: boolean, phrases: readonly string[]): OpeningVerdict {
  if (phrases.length === 0) return 'found';
  const { lines, whole } = opening(segments);
  if (find(lines, phrases)) return 'found';
  return whole || complete ? 'absent' : 'undecided';
}

/**
 * The material with the start phrase cut out of its opening, and a line left with no words dropped.
 * `opened` says the phrase was heard, so the person meant what follows as tasks; `opener` is the voice label
 * of whoever said it.
 */
export function withoutStartPhrase(material: RecordingMaterial, phrases: readonly string[])
  : { material: RecordingMaterial; opened: boolean; opener: string | null } {
  if (!material.transcript || phrases.length === 0) return { material, opened: false, opener: null };
  const found = find(opening(material.transcript).lines, phrases);
  if (!found) return { material, opened: false, opener: null };
  const { cut, address } = found, first = [...cut.keys()][0];
  const transcript = material.transcript.flatMap(line => {
    const span = cut.get(line);
    if (!span) return [line];
    const said = line === first && address ? address : '';
    const text = `${line.text.slice(0, span.start)}${said}${line.text.slice(span.end)}`.replace(/^[\s,.:;!?—–-]+/u, '');
    return /[\p{L}\p{N}]/u.test(text) ? [{ ...line, text }] : [];
  });
  return { material: { ...material, transcript }, opened: true, opener: first?.speaker ?? null };
}
