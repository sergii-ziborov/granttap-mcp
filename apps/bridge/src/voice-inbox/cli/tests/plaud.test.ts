import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ingestDrafts } from '../../store';
import { emptyState } from '../../store/records';
import { acceptanceConversation } from '../../extraction/tests/fixtures';
import { ids, routed } from '../../store/tests/fixture';
import { connectSource, disconnectSource, summary } from '../plaud';

const T = 1_765_000_000_000;

test('connecting keeps one PLAUD account per inbox: same account reconnects, another waits for a disconnect', () => {
  const state = emptyState();
  assert.equal(connectSource(state, { accountHash: 'acct-a', now: T, epoch: 'e1' }), 'connected');
  assert.deepEqual([state.source?.epoch, state.source?.baseline, state.source?.enabled], ['e1', null, true]);
  state.source!.baseline = { at: T, ids: ['old'] };
  state.source!.health = { status: 'reconnect', failures: 2 };
  assert.equal(connectSource(state, { accountHash: 'acct-a', now: T + 1, epoch: 'e2' }), 'reconnected');
  assert.deepEqual([state.source?.epoch, state.source?.health.status, state.source?.baseline?.ids], ['e1', 'ok', ['old']]);
  assert.equal(connectSource(state, { accountHash: 'acct-b', now: T + 2, epoch: 'e3' }), 'other_account');
  assert.equal(state.source?.externalAccountHash, 'acct-a');
  assert.equal(disconnectSource(state), true);
  assert.deepEqual([state.source?.enabled, state.source?.externalAccountHash], [false, null]);
  assert.equal(connectSource(state, { accountHash: 'acct-b', now: T + 3, epoch: 'e4' }), 'connected');
  assert.deepEqual([state.source?.epoch, state.source?.baseline], ['e4', null], 'a new account starts a new epoch and baseline');
  assert.equal(disconnectSource(emptyState()), false);
});

test('the summary counts recordings and lists cards without their text unless asked', () => {
  const state = emptyState();
  connectSource(state, { accountHash: 'acct-a', now: T, epoch: 'e1' });
  state.recordings.push({ fileId: 'rec-1', observedAt: T, createdAt: T, state: 'read', attempts: 0, retryAt: null, readAt: T,
    noteHash: null, transcriptHash: null, mode: 'transcript' }, { fileId: 'rec-0', observedAt: T, createdAt: T - 1, state: 'review_only',
    attempts: 0, retryAt: null, readAt: null, noteHash: null, transcriptHash: null, mode: null, reason: 'before_connection' },
  { fileId: 'rec-2', observedAt: T, createdAt: T, state: 'skipped', attempts: 0, retryAt: T, readAt: T, noteHash: null,
    transcriptHash: null, mode: null, reason: 'no_start_phrase' });
  ingestDrafts(state, { fileId: 'rec-1', fold: routed(acceptanceConversation()), now: T, newId: ids });
  const names = new Map([['p_crabrix', 'Crabrix']]);
  const quiet = summary(state, names, false).join('\n');
  assert.match(quiet, /PLAUD: ok/);
  assert.match(quiet, /Recordings: 1 read, 1 without the start phrase, 1 review only/);
  assert.match(quiet, /ready · Codex · Crabrix · new/);
  assert.match(quiet, /waiting · Claude · Crabrix · new · after 1/);
  assert.doesNotMatch(quiet, /лаборатории/, 'no meeting words without --show');
  assert.match(summary(state, names, true).join('\n'), /подготовь план лаборатории/);
  assert.deepEqual(summary(emptyState(), names, false), ['PLAUD: not connected']);
});

test('the command refuses unknown input and reports an inbox that was never connected without the Keychain', () => {
  const config = mkdtempSync(join(tmpdir(), 'voice-plaud-'));
  try {
    const entry = join(import.meta.dirname, '../../../bin/runtime/voice-plaud.ts');
    const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', entry, ...args],
      { encoding: 'utf8', env: { ...process.env, GRANTTAP_CONFIG_DIR: config } });
    for (const wrong of [['nothing'], ['status', '--wat'], ['sync', '--owner']]) {
      const refused = run(...wrong);
      assert.equal(refused.status, 2, wrong.join(' '));
      assert.match(refused.stderr, /Usage: granttap internal voice-plaud/);
    }
    if (process.platform !== 'darwin') return;
    const status = run('status');
    assert.equal(status.status, 0, status.stderr);
    assert.equal(status.stdout, 'PLAUD: not connected\n');
    assert.equal(run('status', '--settings', join(config, 'missing.json')).status, 2);
  } finally { rmSync(config, { recursive: true, force: true }); }
});
