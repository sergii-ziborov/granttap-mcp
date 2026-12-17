import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { capabilityMatrix } from '../shape';

const folder = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = (name: string) => JSON.parse(readFileSync(join(folder, name), 'utf8')) as Record<string, any>;
const KINDS = /^(string(<(id|date|url|empty)>|=[A-Za-z0-9_.-]{1,32})?|integer|number|boolean|null|…)$/;

function leaves(value: unknown, path: string, out: Array<[string, unknown]>): Array<[string, unknown]> {
  if (Array.isArray(value)) value.forEach(item => leaves(item, `${path}[]`, out));
  else if (value !== null && typeof value === 'object') for (const [key, inner] of Object.entries(value)) leaves(inner, `${path}.${key}`, out);
  else out.push([path, value]);
  return out;
}

test('recorded PLAUD answers are shapes only: no value, name, id or link from the account', () => {
  const shapes = readdirSync(folder).filter(name => name.endsWith('.json') && name !== 'catalog.json');
  assert.equal(shapes.length, 5);
  for (const name of shapes) {
    for (const [path, value] of leaves(read(name), name, [])) assert.match(String(value), KINDS, path);
  }
});

test('the live catalog covers every need, and the importer reads structured answers without get_file', () => {
  const catalog = read('catalog.json');
  assert.deepEqual(catalog.tools.map((tool: { name: string }) => tool.name),
    ['get_current_user', 'list_files', 'get_file', 'get_note', 'get_transcript']);
  const matrix = capabilityMatrix(catalog.tools.map((tool: { name: string; params: string[] }) => ({ name: tool.name,
    description: tool.name === 'get_transcript' ? 'transcript with speaker and timestamps' : tool.name === 'get_note' ? 'notes' : 'recordings',
    inputSchema: { properties: Object.fromEntries(tool.params.map(param => [param, {}])) } })));
  assert.deepEqual(matrix.filter(row => row.tools.length === 0), []);
  const transcript = read('get_transcript.json').structuredContent;
  assert.deepEqual(Object.keys(transcript.segments[0]).sort(),
    ['content', 'end_time', 'original_speaker', 'segment_uid', 'speaker', 'start_time']);
  assert.equal(transcript.complete, 'boolean');
  assert.equal(read('get_note.json').structuredContent.notes[0].data_content, 'string');
  assert.equal(read('list_files.json').structuredContent.data[0].start_at, 'string<date>');
});
