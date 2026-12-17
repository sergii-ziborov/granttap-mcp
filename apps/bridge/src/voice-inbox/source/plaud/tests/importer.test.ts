import assert from 'node:assert/strict';
import test from 'node:test';
import { SourceError } from '../../types';
import { PlaudToolError, plaudSource, type ToolCall } from '../importer';

/** Synthetic answers in the shapes the live server returned (tests/fixtures); no real recording. */
const NOW = Date.parse('2026-12-17T12:00:00Z');
const signal = new AbortController().signal;
type Answers = Record<string, (args: Record<string, unknown>) => unknown>;

function fake(answers: Answers): { call: ToolCall; calls: Array<[string, Record<string, unknown>]> } {
  const calls: Array<[string, Record<string, unknown>]> = [];
  return { calls, call: async (name, args) => {
    calls.push([name, args]);
    const answer = answers[name];
    if (!answer) throw new Error(`unexpected tool ${name}`);
    return answer(args);
  } };
}

const row = (id: string, startAt: string | null, createdAt = '2026-12-17T10:00:00Z') => ({ id, name: 'Synthetic', created_at: createdAt,
  start_at: startAt, duration: 60_000, is_team_file: false, contributed_at: null, serial_number: null });

test('listing reads the whole recent window whatever order the pages come in, newest first, once per id', async () => {
  const pages: Record<number, unknown[]> = {
    1: [row('old', '2026-12-10T08:00:00Z'), ...Array.from({ length: 49 }, (_, index) => row(`a${index}`, '2026-12-12T08:00:00Z'))],
    2: [row('new', '2026-12-17T09:00:00Z'), row('a3', '2026-12-12T08:00:00Z'), row('undated', 'not a date', 'also not')],
  };
  const { call, calls } = fake({ list_files: args => ({ data: pages[args.page as number] ?? [], page: args.page, page_size: 50,
    type: 'file' }) });
  const listed = await plaudSource(call, { clock: () => NOW }).list(null, signal);
  assert.equal(listed.next, null);
  assert.deepEqual(listed.items.slice(0, 2), [{ id: 'new', createdAt: Date.parse('2026-12-17T09:00:00Z') },
    { id: 'a0', createdAt: Date.parse('2026-12-12T08:00:00Z') }]);
  assert.equal(listed.items.length, 52);
  assert.deepEqual(listed.items.at(-1), { id: 'undated', createdAt: null });
  assert.deepEqual(calls.map(([, args]) => args), [{ page: 1, page_size: 50, date_from: '2026-12-02' },
    { page: 2, page_size: 50, date_from: '2026-12-02' }]);
});

test('listing stops at the page cap and refuses an answer whose shape changed', async () => {
  const full = Array.from({ length: 50 }, (_, index) => row(`r${index}`, '2026-12-16T08:00:00Z'));
  const endless = fake({ list_files: args => ({ data: full.map(item => ({ ...item, id: `${item.id}-${args.page}` })), page: args.page,
    page_size: 50 }) });
  assert.equal((await plaudSource(endless.call, { clock: () => NOW, maxPages: 3 }).list(null, signal)).items.length, 150);
  assert.equal(endless.calls.length, 3);
  const changed = fake({ list_files: () => ({ items: [] }) });
  await assert.rejects(plaudSource(changed.call, { clock: () => NOW }).list(null, signal),
    (error: unknown) => error instanceof SourceError && error.kind === 'server');
});

const segment = (uid: string, speaker: string, start: number, content: string, original = 'Speaker 1') =>
  ({ segment_uid: uid, speaker, original_speaker: original, start_time: start, end_time: start + 3_000, content });
const note = (body: string, version: string, type = 'auto_sum_note') => ({ data_type: type, data_tab_name: 'Summary',
  data_title: 'Synthetic', data_content: body, processing_state: 'done', version_ms: version, data_error_code: 0,
  availability: 'available', data_id: 'n', content_id: 'c', file_id: 'f', data_link: 'https://example.invalid/n', data_path: 'p' });
const block = (request: string) => `GRANTTAP_TASKS_V1_BEGIN\n${JSON.stringify({ version: 1, events: [{ id: 'e1', kind: 'new',
  agent: 'Claude', request, quote: 'Клод, проверь план' }] })}\nGRANTTAP_TASKS_V1_END`;

function transcriptPages(pages: unknown[][], options: { complete?: boolean; unit?: string } = {}) {
  return (args: Record<string, unknown>) => {
    const index = args.cursor === undefined ? 0 : Number(String(args.cursor).slice(1));
    const last = index === pages.length - 1;
    return { block: 'transaction', complete: last ? options.complete ?? true : false, segments: pages[index],
      next_cursor: last ? '' : `c${index + 1}`, total: pages.flat().length, returned: pages[index]!.length, offset: 0, limit: 500,
      source: { range: { start: 0, end: 1, unit: options.unit ?? 'segment' } } };
  };
}

test('a recording\'s material is the newest note with a task block and every transcript page', async () => {
  const { call, calls } = fake({
    get_note: () => ({ notes: [note('Plain summary.', '1765900000000', 'auto_sum_note'),
      note(`Summary.\n${block('старый')}`, '1765900000001'), note(`Summary again.\n${block('новый')}`, '1765900000009')] }),
    get_transcript: transcriptPages([[segment('u1', 'Мой голос', 120_000, 'Клод, проверь план.'), segment('u2', '', 125_000, 'Да.', 'Speaker 2')],
      [segment('u3', 'Анна', 130_000, 'Хорошо.')]]),
  });
  const read = await plaudSource(call, { clock: () => NOW }).material('rec-1', signal);
  assert.equal(read.status, 'ready');
  if (read.status !== 'ready') return;
  assert.ok(read.material.note?.includes('новый'));
  assert.deepEqual(read.material.transcript, [
    { id: 'u1', speaker: 'Мой голос', startMs: 120_000, endMs: 123_000, text: 'Клод, проверь план.' },
    { id: 'u2', speaker: 'Speaker 2', startMs: 125_000, endMs: 128_000, text: 'Да.' },
    { id: 'u3', speaker: 'Анна', startMs: 130_000, endMs: 133_000, text: 'Хорошо.' }]);
  assert.equal(read.material.transcriptComplete, true);
  assert.deepEqual(calls.map(([name, args]) => [name, args.cursor ?? null]),
    [['get_note', null], ['get_transcript', null], ['get_transcript', 'c1']]);
  assert.ok(calls.every(([name]) => name !== 'get_file'), 'the tool that hands out audio links is never called');
});

test('times follow the stated unit, are left out when the unit cannot be known, and a short read is incomplete', async () => {
  const seconds = fake({ get_note: () => ({ notes: [] }),
    get_transcript: transcriptPages([[segment('u1', 'A', 12, 'Раз.')]], { unit: 'seconds' }) });
  const inSeconds = await plaudSource(seconds.call, { clock: () => NOW }).material('r', signal);
  assert.equal(inSeconds.status === 'ready' && inSeconds.material.transcript![0]!.startMs, 12_000);
  const unknown = fake({ get_note: () => ({ notes: [] }), get_transcript: transcriptPages([[segment('u1', 'A', 12, 'Раз.')]], { complete: false }) });
  const read = await plaudSource(unknown.call, { clock: () => NOW }).material('r', signal);
  assert.ok(read.status === 'ready' && !('startMs' in read.material.transcript![0]!));
  assert.equal(read.status === 'ready' && read.material.transcriptComplete, false);
  const capped = fake({ get_note: () => ({ notes: [] }),
    get_transcript: transcriptPages([[segment('u1', 'A', 50_000, 'Раз.')], [segment('u2', 'A', 60_000, 'Два.')]]) });
  const short = await plaudSource(capped.call, { clock: () => NOW, maxTranscriptPages: 1 }).material('r', signal);
  assert.deepEqual(short.status === 'ready' && [short.material.transcript!.length, short.material.transcriptComplete], [1, false]);
});

test('nothing ready yet is pending; a failed note read keeps the transcript; transport failures pass through', async () => {
  const empty = fake({ get_note: () => ({ notes: [note('', '1')] }), get_transcript: transcriptPages([[]], { complete: false }) });
  assert.deepEqual(await plaudSource(empty.call, { clock: () => NOW }).material('r', signal), { status: 'pending' });
  const noteFails = fake({ get_note: () => { throw new PlaudToolError(); },
    get_transcript: transcriptPages([[segment('u1', 'A', 50_000, 'Раз.')]]) });
  const read = await plaudSource(noteFails.call, { clock: () => NOW }).material('r', signal);
  assert.deepEqual(read.status === 'ready' && [read.material.note, read.material.transcript!.length], [null, 1]);
  const offline = fake({ get_note: () => { throw new SourceError('network'); }, get_transcript: () => ({}) });
  await assert.rejects(plaudSource(offline.call, { clock: () => NOW }).material('r', signal),
    (error: unknown) => error instanceof SourceError && error.kind === 'network');
});

test('the opening is one short transcript page without the note; nothing heard yet is pending', async () => {
  const { call, calls } = fake({ get_transcript: transcriptPages([[segment('u1', 'Мой голос', 1_000, 'ГрантТап, задачи.')],
    [segment('u2', 'Мой голос', 5_000, 'Кодекс, обнови README.')]], { unit: 'ms' }) });
  const opening = await plaudSource(call, { clock: () => NOW }).opening('rec-1', signal);
  assert.deepEqual(opening, { status: 'ready', complete: false,
    segments: [{ id: 'u1', speaker: 'Мой голос', startMs: 1_000, endMs: 4_000, text: 'ГрантТап, задачи.' }] });
  assert.deepEqual(calls, [['get_transcript', { file_id: 'rec-1', limit: 30 }]]);
  const silent = fake({ get_transcript: transcriptPages([[]], { complete: false }) });
  assert.deepEqual(await plaudSource(silent.call, { clock: () => NOW }).opening('r', signal), { status: 'pending' });
  const refused = fake({ get_transcript: () => { throw new PlaudToolError(); } });
  assert.deepEqual(await plaudSource(refused.call, { clock: () => NOW }).opening('r', signal), { status: 'pending' });
});
