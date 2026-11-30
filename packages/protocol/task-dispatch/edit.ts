import { z } from 'zod';
import { TaskQueueEntry, TaskQueueReorderRefusal } from './reorder';

const identifier = z.string().min(1).max(256);
const jobId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{7,119}$/);
/** The bound a queued job's text already has (`TaskDispatch`). */
const text = z.string().max(32_000);

/**
 * Phone → computer: new text for one of a chat's queued messages that this computer holds and has not
 * started. Only the text changes: its attachments, place, model and the rest stay as they are.
 */
export const TaskQueueEdit = z.object({
  type: z.literal('task.queue.edit'), requestId: identifier, sessionId: identifier, jobId, text,
  createdAt: z.number().finite(),
}).strict();
export type TaskQueueEdit = z.infer<typeof TaskQueueEdit>;

/** A queued message as this computer holds it, with the text it will hand to the agent. */
export const TaskQueueHeldJob = TaskQueueEntry.extend({ text }).strict();
export type TaskQueueHeldJob = z.infer<typeof TaskQueueHeldJob>;

/**
 * Computer → the asking phone only. `completed` carries the job with its new text. `refused` gives a reason
 * (`started`, `missing`, `unavailable`, or `invalid` for text a message cannot have, such as none without
 * attachments) and, while the computer still holds the job, the job with the text it keeps.
 */
export const TaskQueueEditResult = z.object({
  type: z.literal('task.queue.edit.result'), requestId: identifier, sessionId: identifier, jobId,
  phase: z.enum(['completed', 'refused']),
  reason: TaskQueueReorderRefusal.optional(),
  job: TaskQueueHeldJob.optional(),
  createdAt: z.number().finite(),
}).strict().refine(value => (value.phase === 'refused') === (value.reason !== undefined)
  && (value.phase === 'refused' || value.job !== undefined)
  && (value.job === undefined || value.job.jobId === value.jobId));
export type TaskQueueEditResult = z.infer<typeof TaskQueueEditResult>;
