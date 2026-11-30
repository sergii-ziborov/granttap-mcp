import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { withStoreLock } from '../../../../../packages/core/store-file-lock';
import type { TaskDispatch } from '../../../../../packages/protocol/schema';
import { digest, syncDirectory } from '../journal';

const Stored = z.object({
  revision: z.number().int().nonnegative(),
  places: z.record(z.string(), z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)),
}).strict();
export type StoredQueueOrder = z.infer<typeof Stored>;
type Placed = Pick<TaskDispatch, 'jobId' | 'createdAt'>;

/** One reading of the order: a job's place in its chat, and the revision the reading belongs to. */
export type QueueOrderView = { revision: number; placeOf: (job: Placed) => number };

export const queueOrderView = (stored: StoredQueueOrder): QueueOrderView => ({
  revision: stored.revision,
  placeOf: job => stored.places[job.jobId] ?? job.createdAt,
});

/** Without a stored order, every job keeps the place its creation time gives it. */
export const CREATION_ORDER: QueueOrderView = queueOrderView({ revision: 0, places: {} });

/**
 * The places the person gave a room's queued jobs from the phone, kept beside the jobs on this computer.
 * A job without one keeps its creation time. The file is replaced whole, flushed first, under its lock;
 * an unreadable file counts as no reordering, so the queue falls back to creation order.
 */
export class TaskQueueOrder {
  readonly path: string;
  constructor(root: string, room: string) {
    this.path = join(root, digest(room), '.queue-order.json');
  }

  read(): QueueOrderView { return queueOrderView(this.load()); }

  /**
   * Runs `take` under the order's lock, only while the order is still the one read at `revision`. A job
   * started this way either comes before a reorder, which then finds it started, or after one, and then it
   * waits for the next pass to be sorted again.
   */
  takeTurn<T>(revision: number, take: () => T): T | undefined {
    return withStoreLock(this.path, () => this.load().revision === revision ? take() : undefined);
  }

  /** Under the lock: `change` reads the stored order and returns new places to save, or none to keep it. */
  update<T>(change: (current: StoredQueueOrder) => { places?: StoredQueueOrder['places']; result: T }): T {
    return withStoreLock(this.path, () => {
      const current = this.load(), outcome = change(current);
      if (outcome.places) this.save({ revision: current.revision + 1, places: outcome.places });
      return outcome.result;
    });
  }

  private load(): StoredQueueOrder {
    if (!existsSync(this.path)) return { revision: 0, places: {} };
    try {
      const stored = JSON.parse(readFileSync(this.path, 'utf8')) as { value: unknown; digest: string };
      return stored.digest === digest(stored.value) ? Stored.parse(stored.value) : { revision: 0, places: {} };
    } catch { return { revision: 0, places: {} }; }
  }

  private save(value: StoredQueueOrder): void {
    const temporary = join(dirname(this.path), `.queue-order.${randomUUID()}.tmp`);
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      try { writeFileSync(fd, JSON.stringify({ value, digest: digest(value) })); fsyncSync(fd); }
      finally { closeSync(fd); }
      renameSync(temporary, this.path);
      syncDirectory(dirname(this.path));
    } catch (error) {
      try { unlinkSync(temporary); } catch { /* Already renamed or never written. */ }
      throw error;
    }
  }
}
