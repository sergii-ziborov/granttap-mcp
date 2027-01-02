import { createHash } from 'node:crypto';
import { TaskDispatch, type UserAttachment, type UserMessage } from '../../../../../packages/protocol/schema';

const DAY_MS = 86_400_000;
/** A job may not outlive its creation by more than thirty days (`TaskDispatch`). */
const LONGEST_MS = 30 * DAY_MS;

/** No relay ever issued this token: it marks a job that only this computer's own queue knows. */
const directToken = (jobId: string) => createHash('sha256').update(`granttap-direct-job:${jobId}`).digest('hex');

/** Came straight from the phone: no relay holds a copy to ask about, claim or finish. */
export const isDirectJob = (job: Pick<TaskDispatch, 'jobId' | 'token'>): boolean => job.token === directToken(job.jobId);

/**
 * A waiting message as a job of this computer's queue. The message's own id is the job's, so a message sent
 * again is the same job. Nothing when the queue cannot carry it (no chat, an answer to a question, a schedule
 * beyond what a job may wait).
 */
export function directJob(message: UserMessage, attachments: UserAttachment[], now = Date.now()): TaskDispatch | undefined {
  const { queue, attachmentRefs: _refs, attachments: _inline, ...operation } = message;
  if (!queue || !message.messageId || !message.sessionId || message.requestId) return undefined;
  // A message that waited on the phone for weeks keeps its place as well as a job's thirty days allow.
  const createdAt = Math.min(Math.max(Math.floor(queue.place), now - 20 * DAY_MS), now + 300_000);
  const notBefore = Math.max(createdAt, queue.notBefore ?? createdAt);
  const parsed = TaskDispatch.safeParse({
    type: 'task.dispatch', jobId: message.messageId, token: directToken(message.messageId), sessionId: message.sessionId,
    notBefore, createdAt, expiresAt: Math.min(createdAt + LONGEST_MS, Math.max(notBefore, now) + 7 * DAY_MS),
    operation: { ...operation, ...(attachments.length ? { attachments } : {}) },
  });
  return parsed.success ? parsed.data : undefined;
}
