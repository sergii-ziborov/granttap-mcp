import type { SyncResult } from './poller';

/** Proposed client defaults: about a minute between passes, five minutes once nothing has happened for a while. */
export const SYNC_INTERVAL_MS = 60_000;
export const IDLE_INTERVAL_MS = 5 * 60_000;
const IDLE_PASSES = 10;

export type VoiceInboxSchedule = { syncNow(): Promise<SyncResult>; stop(): void };
type Timer = (run: () => void, ms: number) => { cancel(): void };

const nodeTimer: Timer = (run, ms) => {
  const handle = setTimeout(run, ms);
  handle.unref();
  return { cancel: () => clearTimeout(handle) };
};

/**
 * Runs the importer's passes in the persistent monitor, never in a session MCP server. The next pass is
 * planned only after the last one finished, so passes never overlap; a sleeping computer simply runs it late.
 */
export function startVoiceInbox(input: { sync: { pass(): Promise<SyncResult>; stop(): void }; isLeader?: () => boolean;
  random?: () => number; setTimer?: Timer }): VoiceInboxSchedule {
  const random = input.random ?? Math.random, setTimer = input.setTimer ?? nodeTimer;
  let timer: { cancel(): void } | null = null, stopped = false, idle = 0;
  const plan = () => {
    if (stopped) return;
    const base = idle >= IDLE_PASSES ? IDLE_INTERVAL_MS : SYNC_INTERVAL_MS;
    timer = setTimer(tick, Math.round(base * (1 + (random() - 0.5) * 0.2)));
  };
  const track = (result: SyncResult) => { idle = result.discovered + result.read > 0 ? 0 : idle + 1; return result; };
  function tick(): void {
    if (stopped) return;
    if (input.isLeader && !input.isLeader()) { plan(); return; }
    void input.sync.pass().then(track, () => undefined).finally(plan);
  }
  tick();
  return {
    syncNow: () => input.sync.pass().then(track),
    stop() { stopped = true; timer?.cancel(); input.sync.stop(); },
  };
}
