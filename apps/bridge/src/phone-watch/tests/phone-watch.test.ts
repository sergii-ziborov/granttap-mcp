import assert from 'node:assert/strict';
import test from 'node:test';
import { ASKING_AWAKE_MS, catalogDue, heartbeatGate, PhoneWatch, WAITING_AWAKE_MS } from '..';

const MINUTE = 60_000;

/** Every heartbeat sent in `minutes`, as minutes after the start, with the loop's ten-second pace. */
function beats(watch: PhoneWatch, clock: { now: number }, minutes: number): number[] {
  const gate = heartbeatGate(watch), from = clock.now, sent: number[] = [];
  for (; clock.now < from + minutes * MINUTE; clock.now += 10_000) if (gate()) sent.push((clock.now - from) / MINUTE);
  return sent;
}

test('a closed app is looked for ten times every 30 seconds and ten times every five minutes, then never', () => {
  const clock = { now: 1_000_000_000 };
  const watch = new PhoneWatch(() => clock.now, () => null);
  watch.heard('iphone', true);
  const sent = beats(watch, clock, 24 * 60), after = sent.filter(at => at >= ASKING_AWAKE_MS / MINUTE);
  assert.equal(after.length, 20, 'twenty looks in a whole day');
  const gaps = after.slice(1).map((at, index) => at - after[index]!);
  assert.deepEqual(gaps, [...Array(9).fill(0.5), 0.5, ...Array(9).fill(5)]);
  assert.equal(watch.state().phase, 'quiet');
});

test('the first message from any phone brings everything back at once', () => {
  const clock = { now: 1_000_000_000 };
  const watch = new PhoneWatch(() => clock.now, () => null);
  let returned = 0;
  const off = watch.onReturn(() => { returned += 1; });
  watch.heard('iphone', true);
  assert.equal(returned, 0, 'nothing to bring back while awake');
  clock.now += 3 * 60 * MINUTE;
  assert.equal(watch.away, true);
  watch.heard('iphone', true);
  assert.equal(watch.away, false);
  assert.equal(returned, 1);
  off();
  clock.now += 3 * 60 * MINUTE;
  watch.heard('iphone', true);
  assert.equal(returned, 1);
});

test('one open device is enough: a closed iPhone does not quiet the computer for an iPad', () => {
  const clock = { now: 1_000_000_000 };
  const watch = new PhoneWatch(() => clock.now, () => null);
  watch.heard('iphone', true);
  for (let minute = 0; minute < 120; minute += 1) { clock.now += MINUTE; watch.heard('ipad', true); }
  assert.equal(watch.away, false);
});

test('an earlier app, which shows chats without asking, is given an hour', () => {
  const clock = { now: 1_000_000_000 };
  const watch = new PhoneWatch(() => clock.now, () => null);
  watch.heard('old', false);
  clock.now += WAITING_AWAKE_MS - 1;
  assert.equal(watch.away, false);
  clock.now += 1;
  assert.equal(watch.away, true);
  watch.heard('new', false);
  watch.heard('new', true);
  watch.heard('new', false);
  clock.now += ASKING_AWAKE_MS;
  assert.equal(watch.away, true, 'an app that asks is known by it, whatever else it sends');
});

test('a computer that has just started looks for its phones again, and waits longer for one seen shortly before', () => {
  const clock = { now: 1_000_000_000 };
  const longAgo = new PhoneWatch(() => clock.now, () => clock.now - 30 * 24 * 60 * MINUTE);
  assert.equal(longAgo.away, false);
  clock.now += ASKING_AWAKE_MS;
  assert.deepEqual(longAgo.state(), { phase: 'looking', look: 1 });
  const start = clock.now;
  const recent = new PhoneWatch(() => clock.now, () => start - 10 * MINUTE);
  recent.state();
  clock.now += 49 * MINUTE;
  assert.equal(recent.away, false);
  clock.now += 2 * MINUTE;
  assert.equal(recent.away, true);
});

test('without a phone the chat list is read every minute for a working agent and every five minutes otherwise', () => {
  const due = (away: boolean, working: boolean, age: number) => catalogDue({ away, working, lastAt: 0, now: age });
  assert.equal(due(false, false, 1), true, 'a phone is there: as before');
  assert.equal(due(true, true, MINUTE - 1), false);
  assert.equal(due(true, true, MINUTE), true);
  assert.equal(due(true, false, 5 * MINUTE - 1), false);
  assert.equal(due(true, false, 5 * MINUTE), true);
});
