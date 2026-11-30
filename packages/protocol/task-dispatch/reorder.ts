import { z } from 'zod';

const identifier = z.string().min(1).max(256);
const jobId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{7,119}$/);

/**
 * Phone → computer: the order the person wants for one chat's queued messages that this computer holds
 * and has not started (`order`, job IDs, first to start first). Only the listed jobs change places; the
 * computer refuses the whole request when one of them has started or is not its own to move.
 */
export const TaskQueueReorder = z.object({
  type: z.literal('task.queue.reorder'), requestId: identifier, sessionId: identifier,
  order: z.array(jobId).min(2).max(32).refine(ids => new Set(ids).size === ids.length, 'A job is listed twice'),
  createdAt: z.number().finite(),
}).strict();
export type TaskQueueReorder = z.infer<typeof TaskQueueReorder>;

/**
 * One of the chat's messages this computer holds. `queuedAt` is its place: the chat's messages start
 * from the smallest, and it is a creation time in milliseconds, so the phone sorts its queue by it.
 * `started` is true once it went to the agent or is being handed over; it can no longer move.
 */
export const TaskQueueEntry = z.object({
  jobId, messageId: identifier.optional(),
  queuedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), started: z.boolean(),
}).strict();
export type TaskQueueEntry = z.infer<typeof TaskQueueEntry>;

/**
 * Why a reorder was refused. `started`: one of the jobs went to the agent or is being handed over.
 * `missing`: this computer does not hold one of them for this chat and phone, for example because it
 * finished, was cancelled or has not arrived. Readers show a code they do not know as a refusal.
 */
export const TaskQueueReorderRefusal = z.string().regex(/^[a-z][a-z_-]{0,39}$/);

/** Computer → the asking phone only: the outcome and the chat's queue on this computer afterwards. */
export const TaskQueueReorderResult = z.object({
  type: z.literal('task.queue.reorder.result'), requestId: identifier, sessionId: identifier,
  phase: z.enum(['completed', 'refused']),
  reason: TaskQueueReorderRefusal.optional(),
  queue: z.array(TaskQueueEntry).max(64),
  createdAt: z.number().finite(),
}).strict().refine(value => (value.phase === 'refused') === (value.reason !== undefined)
  && new Set(value.queue.map(entry => entry.jobId)).size === value.queue.length);
export type TaskQueueReorderResult = z.infer<typeof TaskQueueReorderResult>;
