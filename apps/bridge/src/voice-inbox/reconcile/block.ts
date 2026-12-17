import { z } from 'zod';

/**
 * The machine-readable part a PLAUD summary ends with when the GrantTap template generated it: one JSON
 * object between two marker lines. Everything in it is a claim by the summary model, checked later
 * against the transcript; nothing here is ever run, evaluated or trusted as an instruction.
 */
export const BEGIN_MARKER = 'GRANTTAP_TASKS_V1_BEGIN';
export const END_MARKER = 'GRANTTAP_TASKS_V1_END';

export const BLOCK_LIMITS = { bytes: 128 * 1024, events: 50, depth: 6, text: 2_000, list: 20 } as const;

export const EVENT_KINDS = ['new', 'continue', 'suggest', 'amend', 'cancel', 'remember', 'research'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

const id = z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/);
const text = z.string().max(BLOCK_LIMITS.text).nullish().transform(value => value ?? null);
const list = <T extends z.ZodType>(item: T) => z.array(item).max(BLOCK_LIMITS.list).nullish()
  .transform(value => value ?? []);

const TaskEvent = z.object({
  id,
  kind: z.enum(EVENT_KINDS),
  speaker: text,
  /** Seconds from the start of the recording; a hint, never shown as exact. */
  at: z.number().finite().nonnegative().max(7 * 86_400).nullish().transform(value => value ?? null),
  quote: text, agent: text, project: text, request: text,
  constraints: list(z.string().min(1).max(BLOCK_LIMITS.text)),
  result: text, due: text,
  ref: id.nullish().transform(value => value ?? null),
  after: list(id),
});
export type TaskEvent = z.infer<typeof TaskEvent>;

const Block = z.object({ version: z.literal(1), events: z.array(TaskEvent).max(BLOCK_LIMITS.events) });

export type BlockError = 'missing' | 'multiple' | 'markers' | 'too-large' | 'too-deep' | 'json' | 'schema'
  | 'duplicate-id';
export type BlockRead = { status: 'ok'; events: TaskEvent[] } | { status: 'error'; error: BlockError };

const fence = /^```[A-Za-z]*$/;

function body(note: string): string | BlockError {
  const lines = note.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n').map(line => line.trim());
  const begins = lines.flatMap((line, index) => line === BEGIN_MARKER ? [index] : []);
  const ends = lines.flatMap((line, index) => line === END_MARKER ? [index] : []);
  if (begins.length === 0 && ends.length === 0) return 'missing';
  if (begins.length > 1 && ends.length > 1) return 'multiple';
  if (begins.length !== 1 || ends.length !== 1 || ends[0]! < begins[0]!) return 'markers';
  const inside = lines.slice(begins[0]! + 1, ends[0]!).filter(line => line.length > 0);
  if (inside.length > 0 && fence.test(inside[0]!)) inside.shift();
  if (inside.length > 0 && inside.at(-1) === '```') inside.pop();
  return inside.join('\n');
}

/** The deepest bracket nesting outside strings, counted before parsing so a hostile block never recurses. */
function depth(json: string): number {
  let deepest = 0, current = 0, quoted = false, escaped = false;
  for (const char of json) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') deepest = Math.max(deepest, ++current);
    else if (char === '}' || char === ']') current -= 1;
  }
  return deepest;
}

export function readTaskBlock(note: string): BlockRead {
  const json = body(note);
  if (json === 'missing' || json === 'multiple' || json === 'markers') return { status: 'error', error: json };
  if (Buffer.byteLength(json, 'utf8') > BLOCK_LIMITS.bytes) return { status: 'error', error: 'too-large' };
  if (depth(json) > BLOCK_LIMITS.depth) return { status: 'error', error: 'too-deep' };
  let value: unknown;
  try { value = JSON.parse(json); } catch { return { status: 'error', error: 'json' }; }
  const parsed = Block.safeParse(value);
  if (!parsed.success) return { status: 'error', error: 'schema' };
  const ids = new Set(parsed.data.events.map(event => event.id));
  if (ids.size !== parsed.data.events.length) return { status: 'error', error: 'duplicate-id' };
  return { status: 'ok', events: parsed.data.events };
}
