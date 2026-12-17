import { z } from 'zod';
import type { Segment } from '../../material';
import { BEGIN_MARKER } from '../../reconcile';
import { SourceError, type ListedRecording, type MaterialRead, type OpeningRead, type RecordingSource } from '../types';

/**
 * PLAUD as a Voice Inbox source, over the MCP tools a live run showed (`README.md`): `list_files`,
 * `get_note` and `get_transcript`. `get_file` is never called, since it hands out a link to the audio.
 * Answers are read from `structuredContent`; a shape that no longer fits is a server failure, never a guess.
 */
export type ToolCall = (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;

/** The tool answered with an error for this call only (a missing file, a refused note). */
export class PlaudToolError extends Error {
  constructor() { super('PLAUD tool error'); }
}

export type PlaudSourceOptions = {
  clock: () => number;
  /** Recordings made this many days back are listed each pass; older ones were seen or predate the source. */
  windowDays?: number;
  maxPages?: number;
  maxTranscriptPages?: number;
};

const PAGE_SIZE = 50;
/** Lines read for the start phrase: well past half a minute of speech. */
const OPENING_LIMIT = 30;
const DAY = 86_400_000;
const text = z.string().nullish();
const ListAnswer = z.object({ data: z.array(z.object({ id: z.string().min(1).max(256), start_at: text, created_at: text })) });
const NoteAnswer = z.object({ notes: z.array(z.object({ data_content: text, version_ms: z.union([z.string(), z.number()]).nullish() })) });
const TranscriptAnswer = z.object({
  segments: z.array(z.object({ segment_uid: text, speaker: text, original_speaker: text, start_time: z.number().nullish(),
    end_time: z.number().nullish(), content: text })),
  next_cursor: text, complete: z.boolean().nullish(),
  source: z.object({ range: z.object({ unit: text }).nullish() }).nullish(),
});

function parse<T>(schema: z.ZodType<T>, answer: unknown): T {
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new SourceError('server');
  return parsed.data;
}

function date(value: string | null | undefined): number | null {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

async function list(call: ToolCall, options: PlaudSourceOptions, signal: AbortSignal): Promise<ListedRecording[]> {
  const from = new Date(options.clock() - ((options.windowDays ?? 14) + 1) * DAY).toISOString().slice(0, 10);
  const seen = new Map<string, ListedRecording>();
  for (let page = 1; page <= (options.maxPages ?? 10); page += 1) {
    const { data } = parse(ListAnswer, await call('list_files', { page, page_size: PAGE_SIZE, date_from: from }, signal));
    for (const item of data) {
      if (!seen.has(item.id)) seen.set(item.id, { id: item.id, createdAt: date(item.start_at) ?? date(item.created_at) });
    }
    if (data.length < PAGE_SIZE) break;
  }
  return [...seen.values()].sort((left, right) => (right.createdAt ?? -Infinity) - (left.createdAt ?? -Infinity));
}

/** The newest note that carries a task block, else the newest note with any text. */
async function note(call: ToolCall, id: string, signal: AbortSignal): Promise<string | null> {
  let notes: z.infer<typeof NoteAnswer>['notes'];
  try { notes = parse(NoteAnswer, await call('get_note', { file_id: id }, signal)).notes; } catch (error) {
    if (error instanceof PlaudToolError) return null;
    throw error;
  }
  const bodies = notes.filter(item => item.data_content?.trim())
    .sort((left, right) => Number(right.version_ms ?? 0) - Number(left.version_ms ?? 0)).map(item => item.data_content!);
  return bodies.find(body => body.includes(BEGIN_MARKER)) ?? bodies[0] ?? null;
}

const MS = new Set(['ms', 'millisecond', 'milliseconds']);
const SECONDS = new Set(['s', 'sec', 'second', 'seconds']);
/** Milliseconds per transcript time unit, or null when neither the answer nor the values can tell. */
function scale(unit: string | null | undefined, segments: Array<{ end_time?: number | null }>): number | null {
  const named = unit?.toLowerCase();
  if (named && MS.has(named)) return 1;
  if (named && SECONDS.has(named)) return 1000;
  // Past ten hours in seconds, the values can only be milliseconds.
  return segments.some(item => (item.end_time ?? 0) > 36_000) ? 1 : null;
}

async function transcript(call: ToolCall, id: string, pages: { max: number; limit: number }, signal: AbortSignal)
  : Promise<{ segments: Segment[]; complete: boolean } | null> {
  const rows: z.infer<typeof TranscriptAnswer>['segments'] = [];
  let cursor: string | null | undefined, unit: string | null | undefined, complete = false;
  for (let page = 0; page < pages.max; page += 1) {
    let answer: z.infer<typeof TranscriptAnswer>;
    try {
      answer = parse(TranscriptAnswer, await call('get_transcript',
        { file_id: id, limit: pages.limit, ...(cursor ? { cursor } : {}) }, signal));
    } catch (error) {
      if (error instanceof PlaudToolError) return null;
      throw error;
    }
    rows.push(...answer.segments);
    unit ??= answer.source?.range?.unit;
    cursor = answer.next_cursor;
    complete = !cursor && answer.complete !== false;
    if (!cursor || rows.length >= 50_000) break;
  }
  const factor = scale(unit, rows);
  const time = (value: number | null | undefined) => (factor === null || value === null || value === undefined ? undefined : value * factor);
  const segments = rows.filter(row => row.content?.trim()).map((row, index): Segment => {
    const startMs = time(row.start_time), endMs = time(row.end_time);
    return { id: row.segment_uid || `p${index}`, speaker: row.speaker?.trim() || row.original_speaker?.trim() || null,
      ...(startMs === undefined ? {} : { startMs }), ...(endMs === undefined ? {} : { endMs }), text: row.content! };
  });
  return { segments, complete };
}

export function plaudSource(call: ToolCall, options: PlaudSourceOptions): RecordingSource {
  return {
    async list(_cursor, signal) {
      return { items: await list(call, options, signal), next: null };
    },
    async opening(id, signal): Promise<OpeningRead> {
      const heard = await transcript(call, id, { max: 1, limit: OPENING_LIMIT }, signal);
      if (!heard || heard.segments.length === 0) return { status: 'pending' };
      return { status: 'ready', segments: heard.segments, complete: heard.complete };
    },
    async material(id, signal): Promise<MaterialRead> {
      const summary = await note(call, id, signal);
      const heard = await transcript(call, id, { max: options.maxTranscriptPages ?? 200, limit: 500 }, signal);
      const segments = heard && heard.segments.length > 0 ? heard.segments : null;
      if (summary === null && segments === null) return { status: 'pending' };
      return { status: 'ready', material: { note: summary, transcript: segments, transcriptComplete: segments !== null && heard!.complete } };
    },
  };
}
