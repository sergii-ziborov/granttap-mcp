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
/** New text the person gave queued jobs from the phone, by job ID (`task.queue.edit`). */
const Edits = z.object({ texts: z.record(z.string(), z.string().max(32_000)) }).strict();
export type QueueTexts = z.infer<typeof Edits>['texts'];
type Placed = Pick<TaskDispatch, 'jobId' | 'createdAt'>;

/**
 * One reading of the person's changes: a job's place in its chat, the job with the text it will be handed
 * over with, and the revision the reading belongs to.
 */
export type QueueOrderView = { revision: number; placeOf: (job: Placed) => number; edited: (job: TaskDispatch) => TaskDispatch };

export const queueOrderView = (stored: StoredQueueOrder, texts: QueueTexts = {}): QueueOrderView => ({
  revision: stored.revision,
  placeOf: job => stored.places[job.jobId] ?? job.createdAt,
  edited: job => {
    const text = texts[job.jobId];
    return text === undefined ? job : { ...job, operation: { ...job.operation, text } };
  },
});

/** Without a stored order, every job keeps the place its creation time gives it. */
export const CREATION_ORDER: QueueOrderView = queueOrderView({ revision: 0, places: {} });

/**
 * The places and texts the person gave a room's queued jobs from the phone, kept beside the jobs on this
 * computer. A job without a place keeps its creation time; one without new text keeps its own. Each file is
 * replaced whole, flushed first, under the order's lock, and an edit moves the order's revision on too. An
 * unreadable order file counts as no reordering, an unreadable texts file as no edits. The texts live in
 * their own file, so a runtime from before edits still reads the order.
 */
export class TaskQueueOrder {
  readonly path: string;
  readonly textsPath: string;
  constructor(root: string, room: string) {
    this.path = join(root, digest(room), '.queue-order.json');
    this.textsPath = join(root, digest(room), '.queue-texts.json');
  }

  /** The order first: a texts file read after it is at least as new, and a newer edit moves the revision on. */
  read(): QueueOrderView {
    const order = this.load();
    return queueOrderView(order, this.loadTexts());
  }

  /**
   * Runs `take` under the order's lock, only while the order is still the one read at `revision`. A job
   * started this way either comes before a reorder, which then finds it started, or after one, and then it
   * waits for the next pass to be sorted again.
   */
  takeTurn<T>(revision: number, take: () => T): T | undefined {
    return withStoreLock(this.path, () => this.load().revision === revision ? take() : undefined);
  }

  /**
   * Under the lock: `change` reads the stored order and texts and returns new places or texts to save, or
   * neither to keep them. Texts are saved before the order, whose revision then moves on.
   */
  update<T>(change: (current: StoredQueueOrder, texts: QueueTexts) => {
    places?: StoredQueueOrder['places']; texts?: QueueTexts; result: T;
  }): T {
    return withStoreLock(this.path, () => {
      const current = this.load(), outcome = change(current, this.loadTexts());
      if (outcome.texts) this.save(this.textsPath, { texts: outcome.texts });
      if (outcome.places || outcome.texts) {
        this.save(this.path, { revision: current.revision + 1, places: outcome.places ?? current.places });
      }
      return outcome.result;
    });
  }

  private load(): StoredQueueOrder {
    return readStored(this.path, Stored) ?? { revision: 0, places: {} };
  }

  private loadTexts(): QueueTexts {
    return readStored(this.textsPath, Edits)?.texts ?? {};
  }

  private save(path: string, value: unknown): void {
    const temporary = join(dirname(path), `.queue-order.${randomUUID()}.tmp`);
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      try { writeFileSync(fd, JSON.stringify({ value, digest: digest(value) })); fsyncSync(fd); }
      finally { closeSync(fd); }
      renameSync(temporary, path);
      syncDirectory(dirname(path));
    } catch (error) {
      try { unlinkSync(temporary); } catch { /* Already renamed or never written. */ }
      throw error;
    }
  }
}

/** A stored file whose checksum and shape hold, or nothing. */
function readStored<T>(path: string, schema: z.ZodType<T>): T | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const stored = JSON.parse(readFileSync(path, 'utf8')) as { value: unknown; digest: string };
    return stored.digest === digest(stored.value) ? schema.parse(stored.value) : undefined;
  } catch { return undefined; }
}
