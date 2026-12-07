import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { SessionInfo } from '../../../../../../../../packages/protocol/schema';
import { readTranscriptHistory } from '../../../../../transcript-history';
import { codexActivity, scanCodex } from '../..';

test('guardian reviews stay out of catalogs and direct history without filtering ordinary JSON chats', t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-guardian-review-'));
  const previous = process.env.GRANTTAP_CODEX_SESSIONS_DIR;
  process.env.GRANTTAP_CODEX_SESSIONS_DIR = root;
  t.after(() => {
    if (previous === undefined) delete process.env.GRANTTAP_CODEX_SESSIONS_DIR;
    else process.env.GRANTTAP_CODEX_SESSIONS_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const now = Date.now();
  const stamp = new Date(now).toISOString();
  const directory = join(root, ...stamp.slice(0, 10).split('-'));
  mkdirSync(directory, { recursive: true });
  const fixture = (id: string, metadata: object): SessionInfo => {
    const rows = [
      { type: 'session_meta', payload: { id, cwd: root, originator: 'codex_exec', ...metadata } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'APPROVAL REQUEST END' } },
      { type: 'event_msg', payload: { type: 'agent_message', phase: 'final', message: '{"outcome":"allow"}' } },
    ];
    writeFileSync(join(directory, `rollout-${stamp.slice(0, 10)}T00-00-00-${id}.jsonl`),
      rows.map(row => JSON.stringify({ ...row, timestamp: stamp })).join('\n') + '\n');
    return { agent: 'codex', sessionId: id, cwd: root, state: 'idle', startedAt: now, lastActivityAt: now,
      tokensSession: 0, tokensLastTurn: 0 };
  };
  const guardian = fixture('private-review', { thread_source: 'guardian_review' });
  const legacyGuardian = fixture('older-review', { source: { subagent: { other: 'guardian' } } });
  const ordinary = fixture('ordinary-task', { source: 'exec' });

  assert.deepEqual(scanCodex().sessions.map(row => row.sessionId), [ordinary.sessionId]);
  for (const hidden of [guardian, legacyGuardian]) {
    assert.deepEqual(codexActivity(hidden), []);
    assert.equal(readTranscriptHistory(hidden), undefined);
  }
  assert.ok(readTranscriptHistory(ordinary)?.entries.some(row => row.text === '{"outcome":"allow"}'));
  assert.deepEqual(scanCodex().sessions.map(row => row.sessionId), [ordinary.sessionId]);
});
