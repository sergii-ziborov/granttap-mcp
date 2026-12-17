import assert from 'node:assert/strict';
import test from 'node:test';
import { capabilityMatrix, readOnlyTool, shapeOf } from '../shape';

test('a shape names fields and kinds but carries no value, count or data-like key', () => {
  const response = {
    items: [
      { id: 'f3a9c2e1-0000-4000-8000-1234567890ab', title: 'Встреча с Анной', created_at: '2026-12-16T09:30:00Z',
        duration: 3600, starred: false, url: 'https://example.invalid/x', note: null },
      { id: '9c1d2e3f-0000-4000-8000-ba0987654321', title: 'Second', created_at: 1765000000000, duration: 12.5, starred: true, url: 'https://e.invalid', note: 'x' },
    ],
    speakers: { 'Анна': 3, 'Speaker 2': 1 },
    byId: { '0123456789abcdef0123': { ok: true } },
    next_cursor: '',
  };
  const shape = shapeOf(response);
  const text = JSON.stringify(shape);
  for (const secret of ['Встреча', 'Анна', 'Second', '3600', '1765000000000', 'example.invalid', 'f3a9c2e1', '0123456789abcdef0123']) {
    assert.equal(text.includes(secret), false, secret);
  }
  assert.deepEqual(shape, {
    byId: { '<key>': { ok: 'boolean' } },
    items: [{ created_at: ['string<date>', 'integer'], duration: ['integer', 'number'], id: 'string<id>',
      note: ['null', 'string'], starred: 'boolean', title: 'string', url: 'string<url>' }],
    next_cursor: 'string<empty>',
    speakers: { '<key>': 'integer' },
  });
});

test('JSON inside MCP text content is described as its own shape, and depth is bounded', () => {
  const content = { content: [{ type: 'text', text: JSON.stringify({ transcript: [{ speaker: 'A', start: 1, text: 'secret words' }] }) }] };
  assert.deepEqual(shapeOf(content), { content: [{ text: { '<json>': { transcript: [{ speaker: 'string', start: 'integer',
    text: 'string' }] } }, type: 'string' }] });
  let deep: unknown = 'leaf';
  for (let index = 0; index < 20; index += 1) deep = { next: deep };
  assert.ok(JSON.stringify(shapeOf(deep)).includes('"…"'));
  assert.deepEqual(shapeOf([]), []);
});

test('only read-only tools are called, never audio, and the matrix maps what Voice Inbox needs', () => {
  for (const name of ['list_files', 'get_note', 'get_transcript', 'search_recordings', 'get_current_user']) {
    assert.equal(readOnlyTool(name), true, name);
  }
  for (const name of ['get_audio', 'download_file', 'delete_file', 'logout', 'update_note', 'share_file', 'get_audio_url']) {
    assert.equal(readOnlyTool(name), false, name);
  }
  const matrix = capabilityMatrix([
    { name: 'list_files', description: 'List recordings with pagination', inputSchema: { properties: { cursor: {} } } },
    { name: 'get_transcript', description: 'Transcript with speakers and timestamps', inputSchema: { properties: { file_id: {} } } },
    { name: 'get_note', description: 'AI summary note of a file', inputSchema: {} },
    { name: 'get_current_user', description: 'The signed-in account', inputSchema: {} },
  ]);
  assert.deepEqual(matrix.map(row => [row.need, row.tools]), [
    ['list recordings', ['list_files']], ['page through recordings', ['list_files']], ['read summary', ['get_note']],
    ['read transcript', ['get_transcript']], ['speakers and times', ['get_transcript']], ['account identity', ['get_current_user']],
  ]);
});
