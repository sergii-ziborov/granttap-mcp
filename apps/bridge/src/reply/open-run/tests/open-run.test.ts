import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { SessionInfo } from '../../../../../../packages/protocol/schema';
import { deliverToSession, stopDeliveries } from '../..';
import { blockingDeliveries, isDeliveryInFlight } from '../../in-flight';
import { taskDispatchReady } from '../../../task-dispatch/worker/readiness';
import { openRunOf } from '../settings';
import { ClaudeOutput, messageIdFrom, ownAnswer } from '../output';

/**
 * Claude Code 2.1.357 as measured on 28 December 2026: a turn whose text says "background" leaves a task that
 * ends when the file `finish` appears, and a message on the input is answered meanwhile. Measured on 29 December:
 * a turn of several commands (here "steps") reads a message after the command it is at, answers it and goes on,
 * and has one result; a turn without commands reads it once it ended.
 */
const FAKE = String.raw`#!/usr/bin/env node
const fs = require('node:fs'), readline = require('node:readline');
const out = row => process.stdout.write(JSON.stringify(row) + '\n');
const log = line => fs.appendFileSync('log', line + '\n');
let tasks = 0, eof = false, busy = false;
const queue = [];
const args = process.argv.slice(2);
log('start ' + process.pid);
const leave = () => { if (eof && !busy && !queue.length && !tasks) { log('exit'); process.exit(0); } };
const turn = row => {
  busy = true;
  const text = row.message.content;
  log('turn ' + text);
  out({ type: 'system', subtype: 'init' });
  if (row.uuid || !row.synthetic) out({ type: 'user', isReplay: true, uuid: row.uuid || 'aaaaaaaa-0000-4000-8000-000000000000', message: row.message });
  if (/crash/.test(text)) process.exit(3);
  if (/background/.test(text)) { tasks = 1; out({ type: 'system', subtype: 'background_tasks_changed', tasks: [{}] }); }
  if (/forever/.test(text)) return;
  if (/steps/.test(text)) {
    const step = setInterval(() => {
      for (const next of queue.splice(0)) { log('took ' + next.message.content); out({ type: 'user', isReplay: true, uuid: next.uuid, message: next.message }); }
      if (!fs.existsSync('done')) return;
      clearInterval(step);
      busy = false;
      out({ type: 'result', is_error: false, result: 'answer to: ' + text, session_id: 'chat' });
      leave();
    }, 30);
    return;
  }
  setTimeout(() => {
    busy = false;
    out({ type: 'result', is_error: false, result: 'answer to: ' + text, session_id: 'chat' });
    if (queue.length) turn(queue.shift()); else leave();
  }, /slowly/.test(text) ? 800 : 30);
};
const lines = readline.createInterface({ input: process.stdin });
lines.on('line', line => {
  const row = JSON.parse(line);
  if (row.type === 'control_request') {
    log('control ' + JSON.stringify(row.request));
    const refused = row.request.mode === 'plan';
    out({ type: 'control_response', response: refused ? { subtype: 'error', request_id: row.request_id, error: 'no' }
      : { subtype: 'success', request_id: row.request_id } });
    return;
  }
  if (busy) queue.push(row); else turn(row);
});
lines.on('close', () => { eof = true; log('eof'); leave(); });
setInterval(() => {
  if (!tasks || busy || !fs.existsSync('finish')) return;
  tasks = 0;
  out({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
  turn({ synthetic: true, message: { content: 'notification' } });
}, 20);
`;

const skip = process.platform === 'win32';
let number = 0;

function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'granttap-open-run-'));
  const before = { bin: process.env.GRANTTAP_CLAUDE_BIN, config: process.env.GRANTTAP_CONFIG_DIR };
  writeFileSync(join(root, 'claude'), FAKE, { mode: 0o755 });
  process.env.GRANTTAP_CLAUDE_BIN = join(root, 'claude');
  process.env.GRANTTAP_CONFIG_DIR = join(root, 'config');
  t.after(() => {
    writeFileSync(join(root, 'finish'), '');
    for (const [name, value] of [['GRANTTAP_CLAUDE_BIN', before.bin], ['GRANTTAP_CONFIG_DIR', before.config]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  const session: SessionInfo = { sessionId: `open-run-${number += 1}`, agent: 'claude', cwd: root, state: 'idle', startedAt: 1,
    lastActivityAt: 1, tokensSession: 0, tokensLastTurn: 0 };
  const log = () => { try { return readFileSync(join(root, 'log'), 'utf8').trim().split('\n'); } catch { return []; } };
  return { session, log, finish: () => writeFileSync(join(root, 'finish'), ''), done: () => writeFileSync(join(root, 'done'), ''),
    starts: () => log().filter(line => line.startsWith('start')).length };
}

async function until(check: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (!check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
  assert.ok(check(), what);
}

const text = (result: Awaited<ReturnType<typeof deliverToSession>>) => result.ok ? result.text : `error: ${result.error}`;

test('a message reaches a chat at once while its background work goes on, in the same process', { skip }, async t => {
  const { session, log, finish, starts } = fixture(t);
  const first = deliverToSession(session, 'background tests', 20_000, [], { messageId: 'm1' });
  assert.equal(openRunOf(session, {}), undefined, 'a turn still going takes no message');
  await until(() => !!openRunOf(session, {}), 'the turn ended and background work keeps the process');
  assert.equal(isDeliveryInFlight(session.sessionId), true);

  const second = deliverToSession(session, 'what now?', 20_000, [], { messageId: 'm2' });
  assert.equal(openRunOf(session, {}), undefined, 'one message at a time');
  assert.equal(blockingDeliveries(() => true).length, 1, 'an update waits for the answer only this monitor can deliver');
  assert.equal(text(await second), 'answer to: what now?');
  assert.equal(text(await deliverToSession(session, 'and now?', 20_000, [], { messageId: 'm3' })), 'answer to: and now?');
  assert.equal(starts(), 1, 'no second process on the same conversation');
  assert.ok(!log().includes('exit'), 'the background work was not stopped');
  assert.equal(isDeliveryInFlight(session.sessionId), true, 'the run still holds its chat');

  finish();
  assert.equal(text(await first), 'answer to: background tests', 'the run answers its own message, not the later ones');
  await until(() => !isDeliveryInFlight(session.sessionId), 'the chat is free');
  assert.deepEqual(log().slice(-3), ['turn notification', 'eof', 'exit']);
});

test('a message sent with Send now reaches a turn that is going on, and the turn goes on', { skip }, async t => {
  const { session, log, done, starts } = fixture(t);
  const chosen = { model: 'opus', permissionMode: 'acceptEdits' };
  const first = deliverToSession(session, 'steps', 20_000, [], { ...chosen, messageId: 'm1' });
  await until(() => !!openRunOf(session, chosen, true), 'the turn is going on');
  assert.equal(openRunOf(session, chosen), undefined, 'a queued message still waits for the turn to end');
  assert.equal(openRunOf(session, { ...chosen, permissionMode: 'manual' }, true), undefined, 'another mode waits as well');
  assert.equal(openRunOf(session, { ...chosen, model: 'sonnet' }, true), undefined, 'and another model');

  for (const [words, messageId] of [['one more thing', 'm2'], ['and another', 'm3']] as const) {
    const result = await deliverToSession(session, words, 20_000, [], { ...chosen, messageId });
    assert.deepEqual(result, { ok: true, text: '', sessionId: session.sessionId, delivery: 'native' });
    assert.ok(log().includes(`took ${words}`));
  }
  assert.equal(isDeliveryInFlight(session.sessionId), true, 'the turn still holds its chat');
  assert.ok(!log().some(line => line.startsWith('control')), 'the turn keeps the settings it runs with');
  done();
  assert.equal(text(await first), 'answer to: steps', 'the one result of the turn is its own answer');
  assert.equal(starts(), 1);
  await until(() => !isDeliveryInFlight(session.sessionId), 'the chat is free');
});

test('a message the turn did not read is answered in a turn of its own', { skip }, async t => {
  const { session, starts } = fixture(t);
  const first = deliverToSession(session, 'slowly', 20_000, [], { messageId: 'm1' });
  await until(() => !!openRunOf(session, {}, true), 'the turn is going on');
  const second = deliverToSession(session, 'late', 20_000, [], { messageId: 'm2' });
  assert.equal(text(await second), 'answer to: late');
  assert.equal(text(await first), 'answer to: slowly');
  assert.equal(starts(), 1);
});

test('without background work the process ends with its turn', { skip }, async t => {
  const { session, log } = fixture(t);
  assert.equal(text(await deliverToSession(session, 'hello', 20_000)), 'answer to: hello');
  assert.deepEqual(log().slice(1), ['turn hello', 'eof', 'exit']);
  assert.equal(isDeliveryInFlight(session.sessionId), false);
});

test('the model, mode and effort a message chooses are set in the running process', { skip }, async t => {
  const { session, log, finish } = fixture(t);
  const chosen = { model: 'opus', permissionMode: 'acceptEdits', effort: 'high' };
  const first = deliverToSession(session, 'background', 20_000, [], chosen);
  await until(() => !!openRunOf(session, chosen), 'open');
  assert.equal(openRunOf(session, { permissionMode: 'bypassPermissions' }), undefined,
    'Claude Code cannot enter Bypass permissions in a process started without it');
  await deliverToSession(session, 'same', 20_000, [], chosen);
  assert.ok(!log().some(line => line.startsWith('control')), 'nothing changed, nothing is set');
  await deliverToSession(session, 'other', 20_000, [], { model: 'sonnet', permissionMode: 'manual', effort: 'low' });
  assert.deepEqual(log().filter(line => line.startsWith('control')), [
    'control {"subtype":"set_permission_mode","mode":"default"}', 'control {"subtype":"set_model","model":"sonnet"}',
    'control {"subtype":"apply_flag_settings","settings":{"effortLevel":"low"}}']);
  finish();
  await first;
});

test('a mode the process refuses gives the message a run of its own', { skip }, async t => {
  const { session, starts } = fixture(t);
  const first = deliverToSession(session, 'background', 20_000);
  await until(() => !!openRunOf(session, {}), 'open');
  assert.equal(text(await deliverToSession(session, 'plan it', 20_000, [], { permissionMode: 'plan' })), 'answer to: plan it');
  assert.equal(starts(), 2);
  assert.equal((await first).ok, true, 'its answer is in the chat');
});

test('Stop ends a message handed to a running process, and a crash says so', { skip }, async t => {
  const stopping = fixture(t);
  const first = deliverToSession(stopping.session, 'background', 20_000);
  await until(() => !!openRunOf(stopping.session, {}), 'open');
  const second = deliverToSession(stopping.session, 'forever', 20_000);
  await until(() => stopping.log().includes('turn forever'), 'the message is being answered');
  assert.ok(stopDeliveries(stopping.session.sessionId) > 0);
  assert.match(text(await second), /^error: .*stopped/i);
  await first;

  const crashing = fixture(t);
  const run = deliverToSession(crashing.session, 'background', 20_000);
  await until(() => !!openRunOf(crashing.session, {}), 'open');
  assert.match(text(await deliverToSession(crashing.session, 'crash', 20_000)), /stopped before it finished this turn/);
  assert.equal(text(await run), 'answer to: background', 'the first turn was answered before the crash');
  assert.equal(crashing.starts(), 1, 'a message the agent took is never sent twice');
});

test('a queued message is ready for a running process that takes it, but not while the chat is paused', () => {
  const job = { sessionId: 'chat', deliveryMode: 'queued', operation: { type: 'user.message' } } as never;
  const seen = { inFlight: true, paused: false };
  assert.equal(taskDispatchReady(job, seen), false);
  assert.equal(taskDispatchReady(job, { ...seen, takesMessage: true }), true);
  assert.equal(taskDispatchReady(job, { ...seen, takesMessage: true, paused: true }), false);
});

test("a run's own answer is found in both output formats, whole or in pieces", () => {
  const result = (words: string) => JSON.stringify({ duration_ms: 1, type: 'result', result: words });
  const replay = (uuid: string) => JSON.stringify({ type: 'user', isReplay: true, uuid });
  const id = messageIdFrom('11111111-1111-4111-8111-111111111111');
  assert.match(id, /^[0-9a-f]{8}-1111-4111-8111-111111111111$/);
  const stream = [replay('aaaaaaaa-0000-4000-8000-000000000000'), result('mine'), replay(id), result('theirs'), ''].join('\n');
  assert.equal(ownAnswer(stream), result('mine'));
  assert.equal(ownAnswer([replay('aaaaaaaa-0000-4000-8000-000000000000'), replay(id), result('both'), result('later'), ''].join('\n')),
    result('both'), 'a message read within the run\'s own turn shares its result');
  assert.equal(ownAnswer('{"result":"old format"}'), '{"result":"old format"}');
  const pieces = new ClaudeOutput();
  for (const char of stream) pieces.take(char);
  assert.equal(pieces.answer(), result('mine'));
});
