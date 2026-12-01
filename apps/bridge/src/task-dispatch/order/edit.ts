import { TaskDispatch, type TaskQueueEdit, type TaskQueueEditResult, type TaskQueueHeldJob }
  from '../../../../../packages/protocol/schema';
import type { StoredTaskDispatch } from '../records';
import { heldHere, movable, ownJob, queueEntry, type ReorderContext } from './reorder';
import { queueOrderView, type QueueOrderView, type QueueTexts } from './store';

/** A held job with the text it will be handed over with. */
function heldJob(record: StoredTaskDispatch, view: QueueOrderView): TaskQueueHeldJob {
  return { ...queueEntry(record, view), text: view.edited(record.job).operation.text };
}

/** The texts kept for jobs still pending, with this job's new text, or without it when it is its own again. */
function textsAfter(texts: QueueTexts, record: StoredTaskDispatch, text: string, pending: Set<string>): QueueTexts {
  const next = Object.fromEntries(Object.entries(texts).filter(([id]) => pending.has(id) && id !== record.job.jobId));
  return text === record.job.operation.text ? next : { ...next, [record.job.jobId]: text };
}

/**
 * Gives a queued job new text on this computer, under the lock its start is recorded with: the edit either
 * finds the job started, or comes first and the job waits for the next pass, which hands over the new text.
 * Only the text changes; a job that started, was released with Send now or is not this phone's own for that
 * chat is refused, and so is text the job cannot carry. The answer carries the job as it is now held.
 */
export function editQueuedJob(request: TaskQueueEdit, context: ReorderContext): TaskQueueEditResult {
  const { inbox, order, keyOf, peer } = context;
  const ours = ownJob(request.sessionId, peer, keyOf);
  const answer = (reason: string | undefined, job?: TaskQueueHeldJob): TaskQueueEditResult => ({
    type: 'task.queue.edit.result', requestId: request.requestId, sessionId: request.sessionId, jobId: request.jobId,
    phase: reason ? 'refused' : 'completed', ...(reason ? { reason } : {}), ...(job ? { job } : {}), createdAt: Date.now() });
  const find = (records: StoredTaskDispatch[]) =>
    records.find(record => record.job.jobId === request.jobId && heldHere(record) && ours(record));
  try {
    return order.update((current, texts) => {
      const records = inbox.pendingRecords(), record = find(records), view = queueOrderView(current, texts);
      if (!record) return { result: answer('missing') };
      if (!movable(record)) return { result: answer('started', heldJob(record, view)) };
      const job = record.job;
      if (!TaskDispatch.safeParse({ ...job, operation: { ...job.operation, text: request.text } }).success) {
        return { result: answer('invalid', heldJob(record, view)) };
      }
      const next = textsAfter(texts, record, request.text, new Set(records.map(item => item.job.jobId)));
      const changed = view.edited(job).operation.text !== request.text;
      return { ...(changed ? { texts: next } : {}), result: answer(undefined, heldJob(record, queueOrderView(current, next))) };
    });
  } catch {
    // The text could not be saved (a full disk, a lock held too long): the job keeps the text it had.
    let job: TaskQueueHeldJob | undefined;
    try {
      const record = find(inbox.pendingRecords());
      if (record) job = heldJob(record, order.read());
    } catch { /* Report the refusal alone. */ }
    return answer('unavailable', job);
  }
}
