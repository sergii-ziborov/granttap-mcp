import { z } from 'zod';
import { TaskQueueReorderRefusal } from './reorder';

const identifier = z.string().min(1).max(256);
const jobId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{7,119}$/);

/**
 * Phone → computer, about one queued message this computer holds and has not started. `cancel` takes it
 * out of the queue for good; `release` is the person's Send now: it goes ahead of the chat's other waiting
 * messages and no longer waits for the chat to become idle, or for its scheduled time.
 */
export const TaskQueueControl = z.object({
  type: z.literal('task.queue.control'), requestId: identifier, jobId, action: z.enum(['cancel', 'release']),
  createdAt: z.number().finite(),
}).strict();
export type TaskQueueControl = z.infer<typeof TaskQueueControl>;

/**
 * Computer → the asking phone only. `refused` gives a reason: `started` (the agent has it), `missing` (this
 * computer does not hold it, so nothing is left to cancel) or `unavailable` (the change could not be saved).
 */
export const TaskQueueControlResult = z.object({
  type: z.literal('task.queue.control.result'), requestId: identifier, jobId, action: z.enum(['cancel', 'release']),
  phase: z.enum(['completed', 'refused']), reason: TaskQueueReorderRefusal.optional(),
  createdAt: z.number().finite(),
}).strict().refine(value => (value.phase === 'refused') === (value.reason !== undefined));
export type TaskQueueControlResult = z.infer<typeof TaskQueueControlResult>;
