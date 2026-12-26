/** A job that cannot start yet is asked about on the relay only to notice a cancellation or an expiry. */
export const WAITING_LOOKUP_MS = 5 * 60_000;
/** The same without a phone on the screen: nobody is there to cancel it, and it is asked again before it starts. */
export const AWAY_LOOKUP_MS = 15 * 60_000;
/** A job about to start uses an answer this fresh; the relay's atomic claim decides anyway. */
export const START_LOOKUP_MS = 10_000;
const MAX_PAUSE_MS = 30_000;
/** A failure this long after the last one starts a new count. */
const FORGET_FAILURES_MS = 5 * 60_000;

/**
 * When each queued job was last asked about on the relay, and how long one that keeps failing there rests.
 * Every waiting job used to be asked about on each two-second pass, about 470 requests a minute for a dozen
 * messages; the relay's connection limit then refused the computer's other requests as well.
 */
export class RelayLookups {
  private readonly askedAt = new Map<string, number>();
  private readonly failures = new Map<string, { count: number; until: number }>();

  due(id: string, everyMs: number, now: number): boolean {
    const age = now - (this.askedAt.get(id) ?? -Infinity);
    return age < 0 || age >= everyMs;
  }

  asked(id: string, now: number): void { this.askedAt.set(id, now); }

  /** The first failure is tried again on the next pass; later ones wait 4, 8, 16 and then 30 seconds. */
  failed(id: string, now: number): void {
    const last = this.failures.get(id);
    const count = last && now - last.until < FORGET_FAILURES_MS ? last.count + 1 : 1;
    this.failures.set(id, { count, until: count < 2 ? now : now + Math.min(MAX_PAUSE_MS, 1_000 * 2 ** Math.min(count, 5)) });
    this.askedAt.delete(id);
  }

  resting(id: string, now: number): boolean {
    const failure = this.failures.get(id);
    return !!failure && now < failure.until && failure.until - now <= MAX_PAUSE_MS;
  }

  /** Forgets the jobs that left the queue. */
  keep(ids: ReadonlySet<string>): void {
    for (const map of [this.askedAt, this.failures]) for (const id of map.keys()) if (!ids.has(id)) map.delete(id);
  }
}
