import type { Source } from '../store';
import { SourceError } from '../source/types';

export const MINUTE = 60_000;
/** The longest a failing source waits between attempts. */
export const MAX_BACKOFF_MS = 30 * MINUTE;
/** How long a recording may wait for its transcript or summary before it is shown as stalled. */
export const MATERIAL_PATIENCE_MS = 24 * 60 * MINUTE;

/** Exponential from one minute, ±10 % jitter, capped at half an hour. */
export function backoffDelay(failures: number, random: () => number): number {
  const base = MINUTE * 2 ** Math.max(0, failures - 1);
  return Math.min(MAX_BACKOFF_MS, Math.round(base * (1 + (random() - 0.5) * 0.2)));
}

/** When a recording whose material is not ready yet is asked again: 2, 4, 8 … minutes, at most hourly. */
export function materialRetry(attempts: number): number {
  return Math.min(60 * MINUTE, MINUTE * 2 ** attempts);
}

/** The source's health after a failure. Auth and permission problems stop background reads until a person acts. */
export function failedHealth(source: Source, error: unknown, now: number, random: () => number): Source['health'] {
  const kind = error instanceof SourceError ? error.kind : 'network';
  const failures = source.health.failures + 1;
  if (kind === 'auth') return { status: 'reconnect', code: 'auth', failures };
  if (kind === 'forbidden') return { status: 'forbidden', code: 'forbidden', failures };
  const retryAfter = error instanceof SourceError && kind === 'rate_limited' ? error.retryAfterMs : undefined;
  return { status: 'backoff', code: kind, failures, until: now + (retryAfter ?? backoffDelay(failures, random)) };
}
