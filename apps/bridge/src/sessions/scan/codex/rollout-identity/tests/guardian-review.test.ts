import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { SessionInfo } from '../../../../../../../../packages/protocol/schema';
import { readTranscriptHistory } from '../../../../../transcript-history';
import { codexActivity, scanCodex } from '../..';
import { codexLogPathBySession } from '../../shared';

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
  const pathFor = (id: string) => join(directory, `rollout-${stamp.slice(0, 10)}T00-00-00-${id}.jsonl`);
  const fixture = (id: string, metadata: object, model?: string): SessionInfo => {
    const rows = [
      { type: 'session_meta', payload: { id, cwd: root, originator: 'codex_exec', ...metadata } },
      ...(model ? [{ type: 'turn_context', payload: { model } }] : []),
      { type: 'event_msg', payload: { type: 'user_message', message: 'APPROVAL REQUEST END' } },
      { type: 'event_msg', payload: { type: 'agent_message', phase: 'final', message: '{"outcome":"allow"}' } },
    ];
    writeFileSync(pathFor(id),
      rows.map(row => JSON.stringify({ ...row, timestamp: stamp })).join('\n') + '\n');
    return { agent: 'codex', sessionId: id, cwd: root, state: 'idle', startedAt: now, lastActivityAt: now,
      tokensSession: 0, tokensLastTurn: 0 };
  };
  const guardian = fixture('private-review', { thread_source: 'guardian_review' });
  const legacyGuardian = fixture('older-review', { source: { subagent: { other: 'guardian' } } });
  const modelInMeta = fixture('legacy-review-model', { source: 'exec', model: 'codex-auto-review' });
  const modelInTurn = fixture('legacy-review-turn', { source: 'exec' }, 'codex-auto-review');
  const ordinary = fixture('ordinary-task', { source: 'exec' }, 'gpt-fixture');

  assert.deepEqual(scanCodex().sessions.map(row => row.sessionId), [ordinary.sessionId]);
  for (const hidden of [guardian, legacyGuardian, modelInMeta, modelInTurn]) {
    for (const cached of [false, true]) {
      if (cached) codexLogPathBySession.set(hidden.sessionId, pathFor(hidden.sessionId));
      assert.deepEqual(codexActivity(hidden), []);
      if (cached) codexLogPathBySession.set(hidden.sessionId, pathFor(hidden.sessionId));
      assert.equal(readTranscriptHistory(hidden), undefined);
    }
  }
  assert.ok(readTranscriptHistory(ordinary)?.entries.some(row => row.text === '{"outcome":"allow"}'));
  assert.deepEqual(scanCodex().sessions.map(row => row.sessionId), [ordinary.sessionId]);
});
