/**
 * Stage 0 of the PLAUD source: what its MCP tools return, described by shape alone. A shape names
 * fields and kinds (`string<date>`, `integer`, nested objects, arrays) and never a value, a count or a
 * key that looks like data, so it can be kept as a fixture or logged when PLAUD changes a format.
 */
type Shape = { kind: 'leaf'; name: string } | { kind: 'object'; fields: Map<string, Shape> } | { kind: 'array'; item: Shape | null }
  | { kind: 'json'; inner: Shape } | { kind: 'any'; of: Shape[] } | { kind: 'cut' };

const MAX_DEPTH = 8;
const MAX_ITEMS = 20;
const MAX_VARIANTS = 4;
const DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
const ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|[A-Za-z0-9_-]{24,})$/i;
const FIELD = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
/** Service vocabulary whose short values are part of the contract (a time unit, a processing state), never content. */
const VOCABULARY = new Set(['unit', 'block', 'type', 'data_type', 'content_type', 'availability', 'processing_state',
  'processing_status', 'schema_version', 'workspace_type']);
const WORD = /^[A-Za-z0-9_.-]{1,32}$/;

function text(value: string, depth: number): Shape {
  if (value.length === 0) return { kind: 'leaf', name: 'string<empty>' };
  if (/^[[{]/.test(value)) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed !== null && typeof parsed === 'object') return { kind: 'json', inner: describe(parsed, depth + 1) };
    } catch { /* plain text that starts with a bracket */ }
  }
  if (DATE.test(value)) return { kind: 'leaf', name: 'string<date>' };
  if (/^https?:\/\//i.test(value)) return { kind: 'leaf', name: 'string<url>' };
  return { kind: 'leaf', name: ID.test(value) ? 'string<id>' : 'string' };
}

function describe(value: unknown, depth: number): Shape {
  if (depth > MAX_DEPTH) return { kind: 'cut' };
  if (value === null || value === undefined) return { kind: 'leaf', name: 'null' };
  if (typeof value === 'string') return text(value, depth);
  if (typeof value === 'number') return { kind: 'leaf', name: Number.isInteger(value) ? 'integer' : 'number' };
  if (typeof value !== 'object') return { kind: 'leaf', name: typeof value };
  if (Array.isArray(value)) {
    return { kind: 'array', item: value.slice(0, MAX_ITEMS).map(item => describe(item, depth + 1))
      .reduce<Shape | null>((all, next) => (all ? merge(all, next) : next), null) };
  }
  const fields = new Map<string, Shape>();
  for (const [key, inner] of Object.entries(value)) {
    const name = FIELD.test(key) && !ID.test(key) && !/\d{6,}/.test(key) ? key : '<key>';
    const shape: Shape = VOCABULARY.has(key) && typeof inner === 'string' && WORD.test(inner)
      ? { kind: 'leaf', name: `string=${inner}` } : describe(inner, depth + 1);
    fields.set(name, fields.has(name) ? merge(fields.get(name)!, shape) : shape);
  }
  return { kind: 'object', fields };
}

const same = (left: Shape, right: Shape) => JSON.stringify(render(left)) === JSON.stringify(render(right));

function merge(left: Shape, right: Shape): Shape {
  if (same(left, right)) return left;
  if (left.kind === 'object' && right.kind === 'object') {
    const fields = new Map(left.fields);
    for (const [key, shape] of right.fields) fields.set(key, fields.has(key) ? merge(fields.get(key)!, shape) : shape);
    return { kind: 'object', fields };
  }
  if (left.kind === 'array' && right.kind === 'array') {
    return { kind: 'array', item: left.item && right.item ? merge(left.item, right.item) : left.item ?? right.item };
  }
  if (left.kind === 'json' && right.kind === 'json') return { kind: 'json', inner: merge(left.inner, right.inner) };
  const variants = left.kind === 'any' ? [...left.of] : [left];
  const index = variants.findIndex(item => item.kind === right.kind && right.kind !== 'leaf');
  if (index >= 0) variants[index] = merge(variants[index]!, right);
  else if (!variants.some(item => same(item, right)) && variants.length < MAX_VARIANTS) variants.push(right);
  return { kind: 'any', of: variants };
}

function render(shape: Shape): unknown {
  switch (shape.kind) {
    case 'leaf': return shape.name;
    case 'cut': return '…';
    case 'json': return { '<json>': render(shape.inner) };
    case 'any': return shape.of.map(render);
    case 'array': return shape.item ? [render(shape.item)] : [];
    case 'object': return Object.fromEntries([...shape.fields.keys()].sort().map(key => [key, render(shape.fields.get(key)!)]));
  }
}

export const shapeOf = (value: unknown): unknown => render(describe(value, 0));

/** Tools the probe may call: reads only, never one that hands out audio, never anything that changes the account. */
export function readOnlyTool(name: string, description = ''): boolean {
  return /^(list|get|search|read|fetch|query|find|describe)(?:[_-]|$)/i.test(name)
    && !/(audio|download|upload|delete|remove|update|create|share|logout|login|export|write|set_|edit|send)/i.test(name)
    && !/(presigned|download url|audio download|audio file)/i.test(description);
}

export type ToolSummary = { name: string; description?: string; inputSchema?: { properties?: Record<string, unknown> } };

const NEEDS: Array<[string, (tool: ToolSummary, words: string) => boolean]> = [
  ['list recordings', (tool, words) => /^(list|search)/i.test(tool.name) && /(file|recording)/i.test(words)],
  ['page through recordings', (tool, words) => /^(list|search)/i.test(tool.name) && /(file|recording)/i.test(words)
    && Object.keys(tool.inputSchema?.properties ?? {}).some(key => /(cursor|page|offset|token|after|before)/i.test(key))],
  ['read summary', (tool, words) => !/^(list|search)/i.test(tool.name) && /(note|summar)/i.test(words)],
  ['read transcript', (_tool, words) => /transcri/i.test(words)],
  ['speakers and times', (_tool, words) => /transcri/i.test(words) && /(speaker|timestamp)/i.test(words)],
  ['account identity', tool => /(current_user|whoami|account|profile|(^|_)me$)/i.test(tool.name)],
];

/** Which listed tools look like they cover what Voice Inbox needs; a person confirms it against tools/list. */
export function capabilityMatrix(tools: ToolSummary[]): Array<{ need: string; tools: string[] }> {
  const readable = tools.filter(tool => readOnlyTool(tool.name, tool.description));
  return NEEDS.map(([need, covers]) => ({ need,
    tools: readable.filter(tool => covers(tool, `${tool.name} ${tool.description ?? ''}`)).map(tool => tool.name) }));
}
