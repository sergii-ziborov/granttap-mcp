import { currentSurvivor } from '../survival';

const resourceReasons: Record<string, string> = {
  ENOSPC: 'the computer is out of disk space',
  ENOMEM: 'the computer is low on memory',
  EAGAIN: 'the computer has reached a temporary process limit',
};
const pending = new Map<string, Set<AbortController>>();
export const STOPPED_ERROR = 'Stopped: the chat was paused from the phone.';

/** Attempt may fail only before the provider was created. Never use this around a provider turn. */
export async function retryPrelaunch<T>(attempt: () => T | Promise<T>, timeoutMs: number,
  key?: string, onWait?: (reason: string) => void): Promise<T> {
  const deadline = Date.now() + Math.min(timeoutMs, 30 * 60_000);
  const survivor = currentSurvivor();
  key = survivor?.key ?? key;
  const controller = new AbortController();
  let waiting: Set<AbortController> | undefined;
  let waitMs = 5_000;
  try {
    for (;;) {
      try { return await attempt(); }
      catch (error) {
        const problem = error as (NodeJS.ErrnoException & { cause?: NodeJS.ErrnoException }) | undefined;
        const code = problem?.code ?? problem?.cause?.code;
        const reason = code && Object.hasOwn(resourceReasons, code) ? resourceReasons[code] : undefined;
        if (!reason) throw error;
        const exhausted = () => new Error(`The agent could not start because ${reason}.`, { cause: error });
        if (Date.now() + waitMs >= deadline) throw exhausted();
        if (key && !waiting) {
          waiting = pending.get(key) ?? new Set<AbortController>();
          waiting.add(controller);
          pending.set(key, waiting);
        }
        if (waitMs === 5_000) (onWait ?? survivor?.onResourceWait)?.(reason);
        await waitForRetry(waitMs, controller.signal);
        if (controller.signal.aborted) throw new Error(STOPPED_ERROR);
        if (Date.now() >= deadline) throw exhausted();
        waitMs = Math.min(waitMs * 2, 60_000);
      }
    }
  } finally {
    waiting?.delete(controller);
    if (key && waiting?.size === 0 && pending.get(key) === waiting) pending.delete(key);
  }
}

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

export function abortPrelaunches(key: string): number {
  const waiting = pending.get(key);
  if (!waiting) return 0;
  let stopped = 0;
  for (const controller of waiting) {
    if (controller.signal.aborted) continue;
    controller.abort();
    stopped++;
  }
  return stopped;
}
