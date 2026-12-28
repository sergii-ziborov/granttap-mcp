import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isDeliveryInFlight, newTaskDeliveryKey } from '../../../reply';
import { rememberPublishedCatalog } from '../../../session-catalog';
import { handleUserMessage } from '../user-message';
import { accountFolder } from '../../../agent-accounts';

test('a missing chat and a disabled provider reject delivery instead of acknowledging success', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-outcome-'));
  const prior = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(() => { if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = prior; rmSync(root, { recursive: true, force: true }); });
  const client = { room: 'fixture-room', isConnected: true, send: async () => {},
    sendSession: async () => {}, setSessionKey: () => {} };
  const base = { type: 'user.message' as const, text: 'Synthetic task', createdAt: Date.now() };
  assert.equal(await handleUserMessage(client as never, { ...base, sessionId: 'missing-chat' }), 'rejected');
  writeFileSync(join(root, 'config.json'), JSON.stringify({ providerSettings: { grok: false } }));
  assert.equal(await handleUserMessage(client as never, { ...base, agent: 'grok' }), 'rejected');
});

test('a message to a chat the published catalog knows does not wait for a full provider scan', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-outcome-catalog-'));
  const prior = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(() => { if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = prior; rmSync(root, { recursive: true, force: true }); });
  writeFileSync(join(root, 'config.json'), JSON.stringify({ providerSettings: { grok: false } }));
  const said: string[] = [];
  const client = { room: 'fixture-room', isConnected: true, send: async () => {}, setSessionKey: () => {},
    sendSession: async (payload: { text?: string }) => { if (payload.text) said.push(payload.text); } };
  rememberPublishedCatalog(client as never, { type: 'sessions.status', machine: 'Fixture Mac', generatedAt: Date.now(),
    sessions: [{ sessionId: 'catalog-only-chat', agent: 'grok', state: 'idle', startedAt: 1, lastActivityAt: 2,
      tokensSession: 0, tokensLastTurn: 0, cwd: root }] });
  const outcome = await handleUserMessage(client as never,
    { type: 'user.message', text: 'Synthetic follow-up', createdAt: Date.now(), sessionId: 'catalog-only-chat' });
  assert.equal(outcome, 'rejected');
  assert.deepEqual(said, ['This agent is disabled in GrantTap Settings.'],
    'the catalog row was the target; a rescan would not have found this synthetic chat');
});

test('a long new task from the phone leaves the queue free for the next one', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-outcome-parallel-'));
  const stub = join(root, 'claude-stub');
  writeFileSync(stub, ['#!/usr/bin/env node',
    "setTimeout(() => process.stdout.write(JSON.stringify({ result: 'done', session_id: 'new' })), 400);"].join('\n'),
  { mode: 0o755 });
  const prior = { config: process.env.GRANTTAP_CONFIG_DIR, claude: process.env.GRANTTAP_CLAUDE_BIN };
  process.env.GRANTTAP_CONFIG_DIR = root;
  process.env.GRANTTAP_CLAUDE_BIN = stub;
  t.after(() => {
    for (const [name, value] of [['GRANTTAP_CONFIG_DIR', prior.config], ['GRANTTAP_CLAUDE_BIN', prior.claude]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  const client = { room: 'fixture-room', isConnected: true, send: async () => {},
    sendSession: async () => {}, setSessionKey: () => {} };
  const run = handleUserMessage(client as never, { type: 'user.message', agent: 'claude', messageId: 'message-slow',
    text: 'Synthetic task', createdAt: Date.now() });
  while (!isDeliveryInFlight(newTaskDeliveryKey('claude', 'message-slow'))) await new Promise(next => setTimeout(next, 5));
  assert.equal(isDeliveryInFlight(newTaskDeliveryKey('claude')), false,
    'the readiness check for the next phone task looks at its own operation');
  assert.equal(isDeliveryInFlight(newTaskDeliveryKey('claude', 'message-next')), false);
  assert.equal(await run, 'accepted');
});

test('a new Claude task from the phone starts in the account New Task chose, and a removed account is refused', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-outcome-account-'));
  const stub = join(root, 'claude-stub'), seen = join(root, 'config-dir');
  writeFileSync(stub, ['#!/usr/bin/env node', `require('node:fs').writeFileSync(${JSON.stringify(seen)}, `
    + "process.env.CLAUDE_CONFIG_DIR ?? 'default');", "process.stdout.write(JSON.stringify({ result: 'done' }));"].join('\n'),
  { mode: 0o755 });
  const names = ['GRANTTAP_CONFIG_DIR', 'GRANTTAP_CLAUDE_BIN', 'HOME', 'CLAUDE_CONFIG_DIR'] as const;
  const prior = names.map(name => [name, process.env[name]] as const);
  Object.assign(process.env, { GRANTTAP_CONFIG_DIR: root, GRANTTAP_CLAUDE_BIN: stub, HOME: join(root, 'home') });
  delete process.env.CLAUDE_CONFIG_DIR;
  t.after(() => {
    for (const [name, value] of prior) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(root, 'agent-accounts.json'), JSON.stringify({ version: 1,
    accounts: [{ id: 'work', agent: 'claude', label: 'Work', createdAt: 1 },
      { id: 'moon', agent: 'kimi', label: 'Moon', createdAt: 2, pod: { engine: 'podman', folders: [root] } }] }));
  const said: string[] = [];
  const client = { room: 'fixture-room', isConnected: true, setSessionKey: () => {}, sendSession: async () => {},
    send: async (payload: { text?: string }) => { if (payload.text) said.push(payload.text); } };
  const task = { type: 'user.message' as const, agent: 'claude' as const, text: 'Synthetic task', createdAt: Date.now() };
  assert.equal(await handleUserMessage(client as never, { ...task, messageId: 'in-work', account: 'work' }), 'accepted');
  assert.equal(readFileSync(seen, 'utf8'), accountFolder('work'));
  assert.equal(await handleUserMessage(client as never, { ...task, messageId: 'in-default' }), 'accepted');
  assert.equal(readFileSync(seen, 'utf8'), 'default', 'without an account the chat starts in the default one');
  assert.equal(await handleUserMessage(client as never, { ...task, messageId: 'in-gone', account: 'gone' }), 'rejected');
  assert.match(said.at(-1) ?? '', /This Claude Code account is no longer on this computer/);
  assert.equal(await handleUserMessage(client as never, { ...task, messageId: 'in-moon', account: 'moon' }), 'rejected',
    'a Kimi Code account never starts a Claude Code chat');
  assert.match(said.at(-1) ?? '', /Moon is a Kimi Code account\. Choose it under Kimi Code in New Task\./);
});
