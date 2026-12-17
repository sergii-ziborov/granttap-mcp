import assert from 'node:assert/strict';
import test from 'node:test';
import { IDLE_INTERVAL_MS, startVoiceInbox, SYNC_INTERVAL_MS, type SyncResult } from '..';

function timers() {
  const pending: Array<{ run: () => void; ms: number; cancelled: boolean }> = [];
  return { pending, setTimer: (run: () => void, ms: number) => {
    const timer = { run, ms, cancelled: false };
    pending.push(timer);
    return { cancel: () => { timer.cancelled = true; } };
  } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('passes run one after another, about a minute apart, slower while nothing happens, and only on the leader', async () => {
  const clock = timers(), results: SyncResult[] = [];
  let leader = true, passes = 0, busy = false;
  const sync = { stop: () => {}, pass: async () => {
    assert.equal(busy, false, 'never two passes at once');
    busy = true; passes += 1; await flush(); busy = false;
    const result: SyncResult = { status: 'synced', discovered: passes === 1 ? 1 : 0, read: 0 };
    results.push(result); return result;
  } };
  const schedule = startVoiceInbox({ sync, isLeader: () => leader, random: () => 0.5, setTimer: clock.setTimer });
  await flush(); await flush();
  assert.equal(passes, 1, 'the first pass starts at once');
  assert.equal(clock.pending.at(-1)!.ms, SYNC_INTERVAL_MS);
  for (let index = 0; index < 12; index += 1) { clock.pending.at(-1)!.run(); await flush(); await flush(); }
  assert.equal(clock.pending.at(-1)!.ms, IDLE_INTERVAL_MS, 'idle passes slow down');
  leader = false;
  const before = passes;
  clock.pending.at(-1)!.run(); await flush();
  assert.equal(passes, before, 'a monitor that does not lead does not read');
  await schedule.syncNow();
  assert.equal(passes, before + 1, 'Sync now still runs on the importer when asked');
  schedule.stop();
  assert.ok(clock.pending.at(-1)!.cancelled, 'stop cancels the next pass');
});
