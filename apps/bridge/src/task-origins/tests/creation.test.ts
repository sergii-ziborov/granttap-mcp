import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { handleUserMessage } from '../../monitor/handlers/user-message';
import { handleInboundUserMessage } from '../../monitor/message-delivery';
import { beginDelivery } from '../../delivery';
import { ATTACHMENT_MISSING_ERROR } from '../../../../../packages/protocol/schema';
import { peekAttachment, storeAttachment } from '../../delivery/attachment-store';
import { resolveTaskOriginJob, TaskOriginRegistry } from '../index';
import { inspectRepository } from '../../mesh/catalog';
import { computerId } from '../../mesh/identity/computer';
import { localMeshStore, resetLocalMeshStore } from '../../mesh/local-remote/local';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'granttap-origin-creation-'));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(() => {
    if (previous === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(root, 'config.json'), JSON.stringify({ providerSettings: { codex: true } }));
  const said: { text: string; sessionId?: string; kind?: string; originMessageId?: string }[] = [];
  const client = { room: 'room', isConnected: true, setSessionKey: () => {},
    send: async (payload: { text: string }) => { said.push(payload); },
    sendSession: async (payload: { text: string }) => { said.push(payload); } };
  const message = { type: 'user.message' as const, text: 'Synthetic task', createdAt: 1,
    messageId: 'parent', taskOriginId: 'parent', agent: 'codex' as const };
  const scope = { room: 'room', peerPublicKey: 'controller', originMessageId: 'parent' };
  return { root, message, scope, said, client, registry: new TaskOriginRegistry(join(root, 'task-origins')) };
}

test('a duplicate native creation reports the existing chat without invoking another provider', async t => {
  const f = fixture(t);
  f.registry.begin(f.scope, { ...f.message, attachments: [] });
  f.registry.complete(f.scope, { ok: true, sessionId: 'native-chat' });
  const result = await handleUserMessage(f.client as never, { ...f.message, createdAt: 2 }, undefined, 'controller');
  assert.equal(result, 'accepted');
  assert.equal(f.said.at(-1)?.sessionId, 'native-chat');
  assert.equal(f.said.at(-1)?.kind, 'status');
});

test('a new Codex task appears in the catalog when its first turn starts', async t => {
  const f = fixture(t);
  const bin = join(f.root, 'codex.cjs'), named = join(f.root, 'named');
  const start = join(f.root, 'start'), finish = join(f.root, 'finish');
  writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs');
const event = value => console.log(JSON.stringify(value));
event({type:'thread.started', thread_id:'native-first-turn'});
fs.writeFileSync(${JSON.stringify(named)}, 'named');
let started = false;
const timer = setInterval(() => {
  if (!started && fs.existsSync(${JSON.stringify(start)})) {
    started = true;
    event({type:'turn.started'});
  }
  if (!fs.existsSync(${JSON.stringify(finish)})) return;
  clearInterval(timer);
  event({type:'item.completed', item:{type:'agent_message',text:'Synthetic final answer'}});
  event({type:'turn.completed'});
}, 10);
`, { mode: 0o755 });
  const previous = process.env.GRANTTAP_CODEX_BIN;
  process.env.GRANTTAP_CODEX_BIN = bin;
  const run = handleUserMessage(f.client as never, f.message, undefined, 'controller');
  try {
    for (let attempt = 0; attempt < 75 && !existsSync(named); attempt++) await setTimeout(10);
    assert.equal(existsSync(named), true);
    assert.deepEqual(f.registry.readyInRoom('room'), [], 'a thread ID alone is not a started turn');
    writeFileSync(start, 'start');
    for (let attempt = 0; attempt < 75 && !f.registry.readyInRoom('room').length; attempt++) await setTimeout(10);
    assert.equal(f.registry.readyInRoom('room')[0]?.sessionId, 'native-first-turn');
    assert.equal(f.registry.lookup(f.scope, 'codex').state, 'waiting', 'the first turn is still running');
    const progress = f.said.find(item => item.sessionId === 'native-first-turn' && item.kind === 'status');
    assert.equal(progress?.text, 'Codex started working.');
    assert.equal(progress?.originMessageId, f.message.messageId);
    assert.ok(!f.said.some(item => item.kind === 'response'));
  } finally {
    writeFileSync(finish, 'finish');
    await run;
    if (previous == null) delete process.env.GRANTTAP_CODEX_BIN;
    else process.env.GRANTTAP_CODEX_BIN = previous;
  }
  assert.equal(f.registry.lookup(f.scope, 'codex').state, 'ready');
});

test('an unclaimed creation releases its reservation, while a workspace failure records a definite failure', async t => {
  const f = fixture(t);
  await assert.rejects(handleUserMessage(f.client as never, f.message,
    async () => { throw new Error('Synthetic cancelled claim'); }, 'controller'));
  assert.equal(f.registry.lookup(f.scope, 'codex').state, 'waiting');
  writeFileSync(join(f.root, 'workspaces'), 'This synthetic path is a file');
  assert.equal(await handleUserMessage(f.client as never, f.message, undefined, 'controller'), 'rejected');
  assert.equal(f.registry.lookup(f.scope, 'codex').state, 'failed');
  assert.ok(f.said.some(item => /Could not create/.test(item.text ?? '')));
  assert.match((f.said.at(-1) as { error?: string }).error ?? '', /^Could not create a Codex task/,
    'the rejection receipt carries the same reason');
});

test('a new task automatically retries a storage failure before launch with its original file', async t => {
  const f = fixture(t);
  const binary = join(f.root, 'codex.cjs'), launched = join(f.root, 'launches');
  const note = 'Original synthetic document';
  writeFileSync(binary, `#!${process.execPath}
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
const path = input.split('Fixture.md: ')[1]?.trim();
if (!path || fs.readFileSync(path, 'utf8') !== ${JSON.stringify(note)}) process.exit(1);
fs.appendFileSync(${JSON.stringify(launched)}, 'launch\\n');
for (const event of [{type:'thread.started',thread_id:'native-file-retry'}, {type:'turn.started'},
  {type:'item.completed',item:{type:'agent_message',text:'Read the file'}}, {type:'turn.completed'}]) {
  console.log(JSON.stringify(event));
}
`, { mode: 0o755 });
  const oldBinary = process.env.GRANTTAP_CODEX_BIN;
  process.env.GRANTTAP_CODEX_BIN = binary;
  t.after(() => {
    if (oldBinary == null) delete process.env.GRANTTAP_CODEX_BIN;
    else process.env.GRANTTAP_CODEX_BIN = oldBinary;
  });
  const ref = { attachmentId: 'staged-original', name: 'Fixture.md', mimeType: 'text/markdown' };
  assert.ok(storeAttachment({ type: 'user.attachment', ...ref, data: Buffer.from(note).toString('base64'),
    createdAt: Date.now() }, f.client.room));
  const original = { ...f.message, attachmentRefs: [ref] };
  let claims = 0;
  const outcome = await handleUserMessage(f.client as never, original, async () => {
    assert.equal(existsSync(launched), false, 'the provider only starts after a recorded claim');
    if (++claims === 1) throw Object.assign(new Error('Temporary disk pressure'), { code: 'ENOSPC' });
  }, 'controller');
  assert.equal(outcome, 'accepted');
  assert.equal(claims, 2, 'the original delivery retries even when the phone sends nothing else');
  assert.equal(f.registry.lookup(f.scope, 'codex').sessionId, 'native-file-retry');
  assert.equal(readFileSync(launched, 'utf8'), 'launch\n');
  assert.equal(peekAttachment(ref.attachmentId, f.client.room), undefined);
});

test('a missing upload can be sent inline while the original task and its follow-up remain pending', async t => {
  const f = fixture(t);
  const binary = join(f.root, 'codex.cjs'), launched = join(f.root, 'launches');
  const note = '# Synthetic attached Markdown';
  writeFileSync(binary, `#!${process.execPath}
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
const path = input.split('Pasted text 1.md: ')[1]?.trim();
if (!path || fs.readFileSync(path, 'utf8') !== ${JSON.stringify(note)}) process.exit(1);
fs.appendFileSync(${JSON.stringify(launched)}, 'launch\\n');
for (const event of [{type:'thread.started',thread_id:'native-inline-note'}, {type:'turn.started'},
  {type:'item.completed',item:{type:'agent_message',text:'Read the file'}}, {type:'turn.completed'}]) {
  console.log(JSON.stringify(event));
}
`, { mode: 0o755 });
  const previous = process.env.GRANTTAP_CODEX_BIN;
  process.env.GRANTTAP_CODEX_BIN = binary;
  t.after(() => {
    if (previous == null) delete process.env.GRANTTAP_CODEX_BIN;
    else process.env.GRANTTAP_CODEX_BIN = previous;
  });
  const file = { name: 'Pasted text 1.md', mimeType: 'text/markdown' };
  const named = { ...f.message, attachmentRefs: [{ ...file, attachmentId: 'unavailable-upload' }] };
  const queued = { jobId: 'follow-up', operation: { type: 'user.message.continue',
    originMessageId: f.scope.originMessageId, agent: 'codex', text: 'Follow up', createdAt: 3 } } as never;
  assert.equal(await handleUserMessage(f.client as never, named, undefined, 'controller'), 'rejected');
  assert.ok(f.said.some(item => (item as { error?: string }).error === ATTACHMENT_MISSING_ERROR));
  assert.equal(existsSync(launched), false);
  assert.equal(resolveTaskOriginJob(f.registry, queued, 'room', 'controller').state, 'waiting');
  assert.ok(!f.said.some(item => item.kind === 'response'), 'the chat has no terminal answer');

  const resent = { ...f.message, messageId: 'new-attempt', retryId: 'new-attempt:123',
    attachments: [{ ...file, data: Buffer.from(note).toString('base64') }] };
  assert.equal(await handleUserMessage(f.client as never, resent, undefined, 'controller'), 'accepted');
  assert.equal(f.registry.lookup(f.scope, 'codex').sessionId, 'native-inline-note');
  assert.equal(resolveTaskOriginJob(f.registry, queued, 'room', 'controller').state, 'ready');
  assert.equal(await handleUserMessage(f.client as never, resent, undefined, 'controller'), 'accepted');
  assert.equal(readFileSync(launched, 'utf8'), 'launch\n');
});

test('a new task refused before it starts tells the phone, fails its follow-ups, and can be retried', async t => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'config.json'), JSON.stringify({ providerSettings: { codex: false } }));
  const lines: string[] = [];
  t.mock.method(process.stderr, 'write', (chunk: unknown) => { lines.push(String(chunk)); return true; });
  assert.equal(await handleUserMessage(f.client as never, f.message, undefined, 'controller'), 'rejected');
  const receipt = f.said.find(item => (item as { type?: string }).type === 'delivery.receipt') as
    { messageId?: string; status?: string; error?: string } | undefined;
  assert.deepEqual([receipt?.messageId, receipt?.status, receipt?.error],
    ['parent', 'rejected', 'Codex is disabled in GrantTap Settings.'], 'the bubble carries the reason, not only a passing note');
  assert.ok(lines.some(line => line === '[monitor] A new Codex task from the phone was refused: Codex is disabled in GrantTap Settings.\n'));
  assert.ok(!lines.some(line => line.includes('Synthetic task')), 'the log never carries the person\'s words');
  assert.equal(f.registry.lookup(f.scope, 'codex').state, 'failed', 'a follow-up fails instead of waiting for a chat');
  const followUp = resolveTaskOriginJob(f.registry, { jobId: 'follow-up', operation: { type: 'user.message.continue',
    originMessageId: 'parent', agent: 'codex', text: 'And now?', createdAt: 3 } } as never, 'room', 'controller');
  assert.equal(followUp.state, 'failed');
  f.registry.refuse(f.scope, f.message);
  assert.equal(f.registry.lookup(f.scope, 'codex').state, 'failed', 'a second refusal changes nothing');
  assert.equal(f.registry.begin(f.scope, { ...f.message, attachments: [], retryId: 'retry-1' }).state, 'started',
    'a retry from the phone starts afresh, whatever it now carries');
});


test('an interrupted new task lease cannot acknowledge a redelivery before validation', async t => {
  const f = fixture(t);
  assert.equal(beginDelivery(f.message.messageId), 'started');
  assert.equal(await handleInboundUserMessage(f.client as never, f.message, async () => {}, 'controller'), false);
  assert.deepEqual(f.said, []);
});


test('a phone task with Markdown starts from a subfolder of its bound checkout', async t => {
  const f = fixture(t);
  const root = join(f.root, 'repo'), cwd = join(root, 'docs');
  const unrelatedCheckout = join(f.root, 'other-checkout');
  const remote = 'https://github.com/example/phone-task-fixture.git';
  for (const directory of [cwd, unrelatedCheckout]) mkdirSync(directory, { recursive: true });
  for (const checkout of [root, unrelatedCheckout]) {
    execFileSync('git', ['init', '-q', checkout]);
    execFileSync('git', ['-C', checkout, 'remote', 'add', 'origin', remote]);
  }
  resetLocalMeshStore();
  t.after(resetLocalMeshStore);
  const repository = inspectRepository(root);
  const store = localMeshStore(), endpoint = computerId(), projectId = 'bound-project';
  store.upsertProject({ projectId, name: 'Fixture', canonicalRepositoryId: repository.canonicalRepositoryId, createdAt: 1 });
  store.upsertBinding({ bindingId: 'local-binding', projectId, endpointId: endpoint, available: true,
    localPathHint: repository.root, repositoryId: repository.canonicalRepositoryId, displayName: 'Fixture' });

  const binary = join(f.root, 'codex.cjs'), marker = join(f.root, 'launched');
  const note = '# File from the phone';
  writeFileSync(binary, `#!${process.execPath}
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
const file = input.split('Pasted text 1.md: ')[1]?.trim();
if (!file || fs.readFileSync(file, 'utf8') !== ${JSON.stringify(note)} || process.cwd() !== ${JSON.stringify(realpathSync(cwd))}) {
  process.exit(1);
}
fs.appendFileSync(${JSON.stringify(marker)}, 'launch\\n');
for (const event of [{type:'thread.started',thread_id:'bound-native'}, {type:'turn.started'},
  {type:'item.completed',item:{type:'agent_message',text:'Read the file'}}, {type:'turn.completed'}]) {
  console.log(JSON.stringify(event));
}
`, { mode: 0o755 });
  const previous = process.env.GRANTTAP_CODEX_BIN;
  process.env.GRANTTAP_CODEX_BIN = binary;
  t.after(() => {
    if (previous == null) delete process.env.GRANTTAP_CODEX_BIN;
    else process.env.GRANTTAP_CODEX_BIN = previous;
  });
  const attachments = [{ name: 'Pasted text 1.md', mimeType: 'text/markdown', data: Buffer.from(note).toString('base64') }];
  const wrong = { ...f.message, messageId: 'other', taskOriginId: 'other', cwd: unrelatedCheckout, projectId, attachments };
  assert.equal(await handleUserMessage(f.client as never, wrong, undefined, 'controller'), 'rejected');
  assert.equal(existsSync(marker), false, 'the same remote does not authorize another checkout');

  const original = { ...f.message, cwd, projectId, attachments };
  assert.equal(await handleUserMessage(f.client as never, original, undefined, 'controller'), 'accepted');
  assert.deepEqual(f.registry.lookup(f.scope, 'codex', projectId), { state: 'ready', sessionId: 'bound-native', projectId });
  assert.equal(readFileSync(marker, 'utf8'), 'launch\n');
});
