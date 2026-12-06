import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { parseCodexJsonl, runCodex } from '../../../reply/process/codex-headless';
import { taskDispatchReady } from '../../../task-dispatch/worker/readiness';
import { codexChatHeldElsewhere, forgetCodexChatHolds } from '..';
import { fixture } from '../../tests/fixture';

const CHAT = '01a1b352-a57d-7b92-af87-e395a01086a6';

function codexHome(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'granttap-codex-lock-'));
  const prior = process.env.GRANTTAP_CODEX_DIR;
  process.env.GRANTTAP_CODEX_DIR = root;
  forgetCodexChatHolds();
  t.after(() => {
    if (prior === undefined) delete process.env.GRANTTAP_CODEX_DIR; else process.env.GRANTTAP_CODEX_DIR = prior;
    forgetCodexChatHolds();
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, 'thread-writer-locks'));
  return root;
}

test('a Codex chat counts as held only while its writer lock is taken, read at most every 15 s', (t) => {
  const home = codexHome(t);
  let held = true, probes = 0;
  const probe = () => { probes += 1; return held; };
  assert.equal(codexChatHeldElsewhere(CHAT, { now: 0, probe, available: true }), false, 'no lock file: nobody holds the chat');
  assert.equal(probes, 0);
  forgetCodexChatHolds();
  writeFileSync(join(home, 'thread-writer-locks', `${CHAT}.lock`), '');
  assert.equal(codexChatHeldElsewhere(CHAT, { now: 1_000, probe, available: true }), true);
  held = false;
  assert.equal(codexChatHeldElsewhere(CHAT, { now: 14_000, probe, available: true }), true, 'the answer is reused for 15 s');
  assert.equal(codexChatHeldElsewhere(CHAT, { now: 16_000, probe, available: true }), false, 'and read again after');
  assert.equal(probes, 2);
  assert.equal(codexChatHeldElsewhere(CHAT, { now: 40_000, probe, available: false }), false, 'without lockf the CLI decides');
  assert.equal(codexChatHeldElsewhere('../escape', { now: 40_000, probe: () => true, available: true }), false);
});

test('an idle Codex chat releases its waiting message as soon as the writer lets it go', (t) => {
  const home = codexHome(t);
  writeFileSync(join(home, 'thread-writer-locks', `${CHAT}.lock`), '');
  let held = true;
  const options = { probe: () => held, available: true };
  const job = { sessionId: CHAT, deliveryMode: 'queued' } as never;
  const session = { agent: 'codex', sessionId: CHAT, state: 'idle' } as never;
  const ready = (now: number, idle: boolean) => taskDispatchReady(job, { session, generatedAt: now,
    paused: false, inFlight: false, heldElsewhere: codexChatHeldElsewhere(CHAT, { ...options, now, idle }) }, now);

  assert.equal(ready(1_000, false), false);
  assert.equal(ready(3_000, true), false, 'a final answer alone does not remove the native writer');
  held = false;
  assert.equal(ready(4_999, true), false);
  assert.equal(ready(5_000, true), true, 'the next queue pass can admit the original job');
});

test('macOS lockf sees a lock another process holds, and neither makes nor removes the file', { skip: process.platform !== 'darwin' }, async (t) => {
  const home = codexHome(t);
  const lock = join(home, 'thread-writer-locks', `${CHAT}.lock`);
  writeFileSync(lock, '');
  const holder = spawn('/usr/bin/lockf', ['-k', lock, '/bin/sleep', '30'], { stdio: 'ignore' });
  t.after(() => holder.kill());
  await delay(300);
  assert.equal(codexChatHeldElsewhere(CHAT), true);
  holder.kill();
  await new Promise(resolve => holder.once('exit', resolve));
  forgetCodexChatHolds();
  assert.equal(codexChatHeldElsewhere(CHAT), false);
  assert.ok(existsSync(lock), 'the lock file stays');
  forgetCodexChatHolds();
  assert.equal(codexChatHeldElsewhere('01a2324a-75bc-70e0-b313-c3e4742c7ea1'), false);
  assert.equal(existsSync(join(home, 'thread-writer-locks', '01a2324a-75bc-70e0-b313-c3e4742c7ea1.lock')), false,
    'no lock file is made');
});

test('a queued message to a Codex chat the app holds stays queued, even one meant to go at once', () => {
  const session = { agent: 'codex', sessionId: CHAT, state: 'idle' } as never;
  const job = { sessionId: CHAT, deliveryMode: 'immediate' } as never;
  const seen = { session, generatedAt: Date.now(), inFlight: false, paused: false };
  assert.equal(taskDispatchReady(job, seen), true);
  assert.equal(taskDispatchReady(job, { ...seen, heldElsewhere: true }), false);
});

test("a Codex notice does not turn the turn's answer into a failure; a failed turn stays one", () => {
  const notice = JSON.stringify({ type: 'item.completed', item: { id: 'item_0', type: 'error',
    message: 'This session was recorded with model `gpt-6.2-sol` but is resuming with `gpt-6.1-sol`.' } });
  const answer = JSON.stringify({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: 'OK' } });
  const lines = (...rows: string[]) => [JSON.stringify({ type: 'thread.started', thread_id: CHAT }), ...rows].join('\n');
  assert.deepEqual(parseCodexJsonl(lines(notice, '{"type":"turn.started"}', answer, '{"type":"turn.completed"}')),
    { ok: true, text: 'OK', sessionId: CHAT });
  assert.equal(parseCodexJsonl(lines('{"type":"error","message":"Reconnecting... 1/2"}', answer,
    '{"type":"turn.completed"}')).ok, true, 'a reconnect the turn survived');
  assert.deepEqual(parseCodexJsonl(lines(answer, '{"type":"turn.failed","error":{"message":"quota"}}')),
    { ok: false, error: 'quota' });
  assert.equal(parseCodexJsonl(lines(notice)).ok, false, 'a notice and no completed turn is no answer');
});

test('browser completion metadata does not replace the answer sent after a Codex run', () => {
  const answer = { type: 'item.completed', item: { type: 'agent_message', text: 'Site verified.' } };
  const marker = { type: 'item.completed', item: { type: 'agent_message',
    text: '::browser-complete{title="Проверил доступ к сайту"}' } };
  const after = (...rows: object[]) => [{ type: 'thread.started', thread_id: CHAT }, ...rows]
    .map(row => JSON.stringify(row)).join('\n');
  const completed = { type: 'turn.completed' };
  assert.deepEqual(parseCodexJsonl(after(answer, marker, completed)), { ok: true, text: 'Site verified.', sessionId: CHAT });
  assert.deepEqual(parseCodexJsonl(after(marker, completed)), { ok: true, text: '', sessionId: CHAT });
});

test('a Codex chat resumes with its own model unless the phone chose one', async (t) => {
  const f = await fixture(t, undefined, { ownerFound: false });
  const args = join(f.root, 'args.json');
  writeFileSync(process.env.GRANTTAP_CODEX_BIN!, '#!/usr/bin/env node\n'
    + `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(args)}, JSON.stringify(process.argv.slice(2)));\n`
    + "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'done'}}));\n"
    + "console.log(JSON.stringify({type:'turn.completed'}));\n", { mode: 0o755 });
  const session = { ...f.session, state: 'idle' as const, model: 'gpt-6.2-sol' };
  assert.equal((await runCodex(session, 'Go on', 5_000)).ok, true);
  const own = JSON.parse(readFileSync(args, 'utf8')) as string[];
  assert.equal(own[own.indexOf('-m') + 1], 'gpt-6.2-sol');
  await runCodex(session, 'Go on', 5_000, [], { model: 'gpt-6.1-sol', messageId: crypto.randomUUID() });
  const chosen = JSON.parse(readFileSync(args, 'utf8')) as string[];
  assert.equal(chosen[chosen.indexOf('-m') + 1], 'gpt-6.1-sol');
});
