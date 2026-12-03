import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { localTaskTransfers } from '../..';
import { scanSessions } from '../../../sessions/catalog';
import { readTranscriptHistory } from '../../../transcript-history';

test('catalog restores a completed Codex transfer and its answer from the native first turn', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-codex-recovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const logs = join(root, 'sessions');
  const workspace = join(root, 'workspace');
  const config = join(root, 'config');
  const prior = { GRANTTAP_CONFIG_DIR: process.env.GRANTTAP_CONFIG_DIR,
    GRANTTAP_CODEX_SESSIONS_DIR: process.env.GRANTTAP_CODEX_SESSIONS_DIR };
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.GRANTTAP_CONFIG_DIR = config;
  process.env.GRANTTAP_CODEX_SESSIONS_DIR = logs;
  mkdirSync(logs);
  mkdirSync(workspace);
  const stores = localTaskTransfers();
  const acceptedAt = Date.now() - 60_000;
  const transfer = stores.prepare({ eventId: 'fixture-handoff', projectId: 'fixture-project',
    title: 'Original task', sourceSessionId: 'source', workspace, context: 'Old conversation', acceptedAt,
    capsule: { taskId: 'fixture-task', goal: 'Synthetic goal', currentStatus: 'Transfer ready',
      sourceProvider: 'grok', sourceComputer: 'source', targetProvider: 'codex', targetComputer: 'target',
      repository: 'fixture', baseSha: 'a'.repeat(40), workingTree: 'clean', filesChanged: [],
      dependencies: [], resourceClaims: [], remainingWork: [], importantDecisions: [], createdAt: acceptedAt },
  });
  let prompt = '';
  const launch = await stores.deliver(transfer.sessionId, 'Synthetic continuation', [], {}, {
    start: async request => { prompt = request.text; throw new Error('Fixture interrupted before attachment'); },
    resume: async () => assert.fail('No native resume belongs in catalog recovery'),
  });
  assert.equal(launch?.ok, false);
  assert.equal(stores.forEvent(transfer.eventId)?.phase, 'uncertain');

  const nativeId = '08e9aa65-9581-4688-9971-1f7f2570f50a';
  const started = Date.now() - 30_000;
  const timestamp = (offset: number) => new Date(started + offset).toISOString();
  const rollout = (id: string, cwd: string, request: string, done: boolean) => [
    { type: 'session_meta', payload: { id, cwd, originator: 'codex_exec' } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'first' } },
    { type: 'world_state', payload: { fixture: 'x'.repeat(260_000) } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [
      { type: 'input_text', text: 'Photo-1.jpg' }, { type: 'input_image', image_url: 'x'.repeat(300_000) },
      { type: 'input_text', text: request },
    ] } },
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: 'first',
      item: { type: 'UserMessage', content: [{ type: 'text', text: request }] } } },
    ...(done ? [{ type: 'event_msg',
      payload: { type: 'task_complete', turn_id: 'first', last_agent_message: 'Recovered final answer' } }] : []),
  ].map((row, index) => JSON.stringify({ ...row, timestamp: timestamp(index * 100) })).join('\n') + '\n';
  const nativePath = join(logs, `rollout-fixture-${nativeId}.jsonl`);
  const decoy = 'eed422e1-b302-443d-9773-f879aeae8b21';
  writeFileSync(join(logs, `rollout-fixture-${decoy}.jsonl`), rollout(decoy, workspace, 'Unrelated request', true));
  writeFileSync(nativePath, rollout(nativeId, workspace, prompt, false));
  assert.equal(scanSessions().sessions.find(row => row.sessionId === transfer.sessionId)?.state, 'waiting');
  assert.equal(stores.forEvent(transfer.eventId)?.nativeSessionId, undefined);

  writeFileSync(nativePath, rollout(nativeId, workspace, prompt, true));
  const duplicate = '847c517f-ad9e-4612-8e21-fa0260b435ed';
  const duplicatePath = join(logs, `rollout-fixture-${duplicate}.jsonl`);
  writeFileSync(duplicatePath, rollout(duplicate, workspace, prompt, true));
  assert.equal(scanSessions().sessions.find(row => row.sessionId === transfer.sessionId)?.state, 'waiting');
  assert.equal(stores.forEvent(transfer.eventId)?.nativeSessionId, undefined);
  unlinkSync(duplicatePath);

  const { sessions } = scanSessions();
  const alias = sessions.find(row => row.sessionId === transfer.sessionId);
  assert.ok(alias);
  assert.equal(alias.taskId, transfer.capsule.taskId);
  assert.equal(alias.title, 'Original task');
  assert.equal(alias.state, 'idle');
  assert.equal(sessions.some(row => row.sessionId === nativeId), false);
  assert.equal(sessions.some(row => row.sessionId === decoy), true);
  assert.equal(stores.forEvent(transfer.eventId)?.phase, 'active');
  assert.equal(stores.forEvent(transfer.eventId)?.nativeSessionId, nativeId);
  const history = readTranscriptHistory(alias);
  assert.equal(history?.sessionId, transfer.sessionId);
  assert.equal(history?.entries.filter(row => row.kind === 'final').at(-1)?.text, 'Recovered final answer');
});
