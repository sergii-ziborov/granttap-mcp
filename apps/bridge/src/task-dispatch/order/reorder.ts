import type { TaskDispatch, TaskQueueEntry, TaskQueueReorder, TaskQueueReorderResult }
  from '../../../../../packages/protocol/schema';
import type { TaskDispatchInbox } from '../inbox';
import type { StoredTaskDispatch } from '../records';
import { queueOrderView, type QueueOrderView, type StoredQueueOrder, type TaskQueueOrder } from './store';

export type ChatKeyOf = (job: TaskDispatch, peer: string) => string;
export type ReorderContext = { inbox: TaskDispatchInbox; order: TaskQueueOrder; keyOf: ChatKeyOf; peer: string };

/** Phases of a job this computer holds for its chat and has not finished. */
const HELD = new Set(['staged', 'claimed', 'running']);
export const heldHere = (record: StoredTaskDispatch) => HELD.has(record.phase);

/** A job from this phone for the chat a request names: its own session, or the chat its new task became. */
export function ownJob(sessionId: string, peer: string, keyOf: ChatKeyOf) {
  return (record: StoredTaskDispatch) => record.peerPublicKey === peer
    && (record.job.sessionId === sessionId || keyOf(record.job, record.peerPublicKey) === sessionId);
}

/**
 * The order jobs start in: one the person released with Send now first, then by place, then by ID, so
 * two jobs created in the same millisecond keep one order.
 */
export function byPlace(view: QueueOrderView) {
  return (a: StoredTaskDispatch, b: StoredTaskDispatch): number =>
    Number(b.job.deliveryMode === 'immediate') - Number(a.job.deliveryMode === 'immediate')
      || view.placeOf(a.job) - view.placeOf(b.job)
      || (a.job.jobId < b.job.jobId ? -1 : a.job.jobId > b.job.jobId ? 1 : 0);
}

/** Still waiting its turn here: not released with Send now and not taken or being handed to its agent. */
export function movable(record: StoredTaskDispatch): boolean {
  return record.phase === 'staged' && !record.claimId && record.job.deliveryMode !== 'immediate';
}

/** A held job as the phone is told about it: its message, its place and whether it started. */
export function queueEntry(record: StoredTaskDispatch, view: QueueOrderView): TaskQueueEntry {
  const operation = record.job.operation;
  return { jobId: record.job.jobId, ...('messageId' in operation && operation.messageId
    ? { messageId: operation.messageId } : {}), queuedAt: view.placeOf(record.job), started: !movable(record) };
}

/** The chat's jobs from one phone that this computer holds, in the order they start. */
export function chatQueue(records: StoredTaskDispatch[], view: QueueOrderView, ours: (record: StoredTaskDispatch) => boolean):
  TaskQueueEntry[] {
  return records.filter(record => heldHere(record) && ours(record)).sort(byPlace(view)).slice(0, 64)
    .map(record => queueEntry(record, view));
}

/**
 * The listed jobs trade places: the places they held, smallest first, go to them in the requested order,
 * so jobs left out of the request, and ones that arrive later, keep their place among them.
 */
function placesAfter(current: StoredQueueOrder, listed: StoredTaskDispatch[], pending: Set<string>) {
  const view = queueOrderView(current);
  const places = Object.fromEntries(Object.entries(current.places).filter(([id]) => pending.has(id)));
  // Two jobs created in the same millisecond still get places one apart, so the order holds.
  let previous = -Infinity;
  const slots = listed.map(record => view.placeOf(record.job)).sort((a, b) => a - b)
    .map(slot => (previous = Math.max(slot, previous + 1)));
  listed.forEach((record, index) => { places[record.job.jobId] = slots[index] ?? record.job.createdAt; });
  return places;
}

/**
 * Applies a phone's reorder to this computer's durable queue, all of it or none of it. A job that started,
 * or one this computer does not hold for that chat and phone, refuses the whole request. Either way the
 * answer carries the chat's queue as it now stands.
 */
export function reorderChatQueue(request: TaskQueueReorder, context: ReorderContext): TaskQueueReorderResult {
  const { inbox, order, keyOf, peer } = context;
  const ours = ownJob(request.sessionId, peer, keyOf);
  const answer = (reason: string | undefined, queue: TaskQueueEntry[]): TaskQueueReorderResult => ({
    type: 'task.queue.reorder.result', requestId: request.requestId, sessionId: request.sessionId,
    phase: reason ? 'refused' : 'completed', ...(reason ? { reason } : {}), queue, createdAt: Date.now() });
  try {
    return order.update(current => {
      const records = inbox.pendingRecords(), byId = new Map(records.map(record => [record.job.jobId, record]));
      const listed = request.order.map(id => byId.get(id));
      const reason = listed.some(record => !record || !ours(record)) ? 'missing'
        : listed.some(record => !movable(record!)) ? 'started' : undefined;
      if (reason) return { result: answer(reason, chatQueue(records, queueOrderView(current), ours)) };
      const places = placesAfter(current, listed as StoredTaskDispatch[], new Set(byId.keys()));
      const view = queueOrderView({ revision: 0, places }), before = queueOrderView(current);
      // Already in that order: nothing is written, so a job about to start is not sent round again.
      const moved = listed.some(record => view.placeOf(record!.job) !== before.placeOf(record!.job));
      return { ...(moved ? { places } : {}), result: answer(undefined, chatQueue(records, view, ours)) };
    });
  } catch {
    // The order could not be saved (a full disk, a lock held too long): nothing moved.
    let queue: TaskQueueEntry[] = [];
    try { queue = chatQueue(inbox.pendingRecords(), order.read(), ours); } catch { /* Report the refusal alone. */ }
    return answer('unavailable', queue);
  }
}
