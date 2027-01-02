/** What a chat waits on besides the person: its own background work or a usage limit. */
import { z } from 'zod';

/**
 * One thing a chat left running in the background: a command, an agent, a monitor, a workflow, or a
 * wakeup it set for itself (`resumesAt`). `kind` may take values this reader does not know. `title` is
 * the agent's own description of the work, or its command, without secrets.
 */
export const SessionBackgroundWork = z.object({
  id: z.string().min(1).max(128),
  kind: z.string().regex(/^[a-z][a-z_]{0,39}$/),
  title: z.string().min(1).max(160).optional(),
  startedAt: z.number().int().positive().optional(),
  resumesAt: z.number().int().positive().optional(),
});
export type SessionBackgroundWork = z.infer<typeof SessionBackgroundWork>;

export const SessionUsageLimit = z.object({
  resetsAt: z.number().int().positive(),
  window: z.string().max(40).optional(),
  /** Whether this computer will continue the chat itself once the limit resets; on unless turned off. */
  autoContinue: z.boolean().optional(),
});
export type SessionUsageLimit = z.infer<typeof SessionUsageLimit>;

/**
 * The chat's queued phone messages wait on this computer for its usage limit (`usage_limit`) until about
 * `until`: the reset, or the computer's next try after a refusal. Send now still goes at once.
 */
export const SessionQueueHold = z.object({
  reason: z.literal('usage_limit'),
  until: z.number().int().positive(),
}).strict();
export type SessionQueueHold = z.infer<typeof SessionQueueHold>;
