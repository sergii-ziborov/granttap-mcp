import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { SessionInfo } from '../../../../../../packages/protocol/schema';
import { requestApproval } from '../../../approvals';
import { deliverToSession } from '../../../reply';
import { cfg, FakeRelayClient, waitUntil } from '../../../../../../tests/support/approval/approval-lifecycle-fixtures';
import { chatIdOf, localTaskTransfers } from '../..';

const now = Date.now();
const transfer = (event: string, workspace: string) => localTaskTransfers().prepare({ eventId: event,
  projectId: 'fixture-project', sourceSessionId: 'source-codex', title: 'Update the README', workspace,
  branch: 'granttap/fixture', context: 'Synthetic prior visible context', acceptedAt: now,
  capsule: { taskId: 'stable-task', goal: 'Verify transfer', currentStatus: 'Ready', sourceProvider: 'codex',
    sourceComputer: 'fixture', targetProvider: 'claude', targetComputer: 'fixture', repository: 'fixture-repository',
    baseSha: 'a'.repeat(40), workingTree: 'clean', filesChanged: [], dependencies: [], resourceClaims: [],
    remainingWork: ['Verify'], importantDecisions: [], createdAt: now } });

function fixture(t: test.TestContext, claude: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'granttap-one-chat-'));
  const set = { GRANTTAP_CONFIG_DIR: join(root, 'config'), GRANTTAP_CLAUDE_PROJECTS_DIR: join(root, 'projects'),
    GRANTTAP_CLAUDE_BIN: join(root, 'claude.mjs') };
  const previous = Object.fromEntries(Object.keys(set).map(key => [key, process.env[key]]));
  Object.assign(process.env, set);
  mkdirSync(set.GRANTTAP_CLAUDE_PROJECTS_DIR);
  writeFileSync(set.GRANTTAP_CLAUDE_BIN, ['#!/usr/bin/env node', "import fs from 'node:fs';",
    'const args = process.argv.slice(2);', `const root = ${JSON.stringify(root)};`, ...claude].join('\n'), { mode: 0o755 });
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}
const native = (sessionId: string, root: string): SessionInfo => ({ sessionId, agent: 'claude', cwd: root, state: 'working',
  title: 'Continue the existing GrantTap Task', startedAt: now, lastActivityAt: now, tokensSession: 0, tokensLastTurn: 0 });

test('a Claude chat of a moved task is one chat from its first second, with the chosen mode', async t => {
  const root = fixture(t, [
    "fs.writeFileSync(root + '/started.json', JSON.stringify(args));",
    "while (!fs.existsSync(root + '/finish')) await new Promise(done => setTimeout(done, 20));",
    "process.stdout.write(JSON.stringify({ result: 'Done', session_id: args[args.indexOf('--session-id') + 1] }));",
  ]);
  const row = transfer('one-chat', root);
  const chat = localTaskTransfers().catalog([])[0]!;
  const turn = deliverToSession(chat, 'Finish it please', 10_000, [], { permissionMode: 'acceptEdits', effort: 'high' });
  try {
    await waitUntil(() => existsSync(join(root, 'started.json')), 8_000);
    const args = JSON.parse((await import('node:fs')).readFileSync(join(root, 'started.json'), 'utf8')) as string[];
    const nativeId = args[args.indexOf('--session-id') + 1]!;
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'acceptEdits');
    assert.equal(args[args.indexOf('--effort') + 1], 'high');
    assert.equal(chatIdOf('claude', nativeId), row.sessionId);
    assert.equal(chatIdOf('codex', nativeId), nativeId, 'another provider\'s session is never taken for it');
    const listed = localTaskTransfers().catalog([native(nativeId, root)]);
    assert.deepEqual(listed.map(item => [item.sessionId, item.title, item.state]),
      [[row.sessionId, 'Update the README', 'working']], 'the agent\'s own session is not a second chat');
  } finally { writeFileSync(join(root, 'finish'), ''); }
  const result = await turn;
  assert.deepEqual([result.ok, result.ok && result.sessionId], [true, row.sessionId]);
});

test('a Claude launch that never opened a chat is started again later, not resumed under an id nobody holds', async t => {
  const root = fixture(t, [
    "fs.appendFileSync(root + '/runs', args.includes('--resume') ? 'resume ' : 'start ');",
    "process.stderr.write('Not signed in'); process.exit(1);",
  ]);
  const row = transfer('never-opened', root), chat = localTaskTransfers().catalog([])[0]!;
  assert.equal((await deliverToSession(chat, 'Go', 10_000)).ok, false);
  const again = await deliverToSession(chat, 'Go', 10_000);
  assert.match(again.ok ? '' : again.error, /ten minutes/);
  assert.equal((await import('node:fs')).readFileSync(join(root, 'runs'), 'utf8'), 'start ');
  assert.equal(localTaskTransfers().nativeSession({ ...chat, sessionId: row.sessionId }).sessionId, row.sessionId);
});

test('a question of the agent is asked in the chat the person sees, and its answer reaches the agent', async t => {
  const root = fixture(t, []);
  const row = transfer('question', root);
  await localTaskTransfers().deliver(row.sessionId, 'Go', [], {}, {
    start: async () => ({ ok: true, sessionId: 'native-claude', text: 'Started' }), resume: async () => ({ ok: true, text: '' }) });
  const client = new FakeRelayClient();
  const pending = requestApproval(cfg, { type: 'approval.request', requestId: 'moved-question', agent: 'claude',
    kind: 'permission', tool: 'Bash', title: 'git status', risk: 'low', sessionId: 'native-claude', createdAt: Date.now() },
  { client: client as never, timeoutMs: 5_000 });
  await waitUntil(() => client.sent.some(item => item.payload.type === 'approval.request'));
  const asked = client.sent.find(item => item.payload.type === 'approval.request')!.payload;
  assert.equal('sessionId' in asked && asked.sessionId, row.sessionId);
  await client.emit({ type: 'approval.decision', requestId: 'moved-question', sessionId: row.sessionId,
    decision: 'allow', decidedAt: Date.now() });
  const decision = await pending;
  assert.deepEqual([decision.decision, decision.sessionId], ['allow', 'native-claude']);
});

test('a chat held from the phone holds the agent that runs under its own id', async t => {
  const root = fixture(t, []);
  const row = transfer('held', root);
  await localTaskTransfers().deliver(row.sessionId, 'Go', [], {}, {
    start: async () => ({ ok: true, sessionId: 'native-held', text: 'Started' }), resume: async () => ({ ok: true, text: '' }) });
  const { setSessionPaused } = await import('../../../config/access/capability-policy');
  setSessionPaused(row.sessionId, true);
  const hook = async (sessionId: string) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'apps/bridge/src/bin/hooks/claude-hook.ts'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stdin.end(JSON.stringify({ session_id: sessionId, tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: root }));
    await new Promise(resolve => child.on('close', resolve));
    return out;
  };
  const [held, other] = await Promise.all([hook('native-held'), hook('native-other')]);
  assert.match(held, /"deny".*paused this chat from the phone/);
  assert.doesNotMatch(other, /paused this chat/);
});
