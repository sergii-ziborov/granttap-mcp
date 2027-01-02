import type { RelayClient } from '../../../../../packages/core/relay-client';
import { ATTACHMENT_MISSING_ERROR, type TaskQueueControl, type TaskQueueControlResult, type UserMessage }
  from '../../../../../packages/protocol/schema';
import { deliveryReceiptStatus } from '../../delivery';
import { prepareTaskAttachments, sendDeliveryArrival, sendDeliveryReceipt } from '../../monitor/handlers/receipts';
import type { TaskDispatchInbox } from '../inbox';
import { movable } from '../order/reorder';
import type { TaskQueueOrder } from '../order/store';
import { directJob } from './job';

const NOT_QUEUED = 'This computer could not put the message in its queue.';

/**
 * A waiting message straight from a phone. It is on this computer's disk before the phone hears that it arrived;
 * sent again, it is the same job and is only confirmed again. True once it is settled either way; false leaves
 * the message with its sender, who sends it again.
 */
export async function admitQueuedMessage(message: UserMessage, peer: string,
  context: { client: RelayClient; inbox: TaskDispatchInbox }): Promise<boolean> {
  const { client, inbox } = context, id = message.messageId;
  if (!id || !message.sessionId) return false;
  const sessionId = message.sessionId;
  const reply = (status: 'accepted' | 'rejected', error?: string, activityAt?: number) =>
    sendDeliveryReceipt(client, id, status, error, sessionId, peer, activityAt);
  const settled = deliveryReceiptStatus(id, { room: client.room, peerPublicKey: peer, sessionId });
  if (settled) { await reply(settled.status, settled.error, settled.agentActivityAt); return true; }
  const arrived = async () => { await sendDeliveryArrival(client, id, sessionId, peer, inbox.get(id).stagedAt); return true; };
  const probe = directJob({ ...message, text: message.text || '-' }, []);
  const owner = probe && inbox.ownerOf(id);
  if (!probe || owner && owner !== peer) { await reply('rejected', NOT_QUEUED); return true; }
  if (owner) {
    const phase = inbox.status(id)?.phase;
    // Cancelled here by this phone: nothing is left to confirm.
    if (phase === 'cancelled') return true;
    if (phase === 'completed') { await reply('accepted'); return true; }
    return arrived();
  }
  const prepared = prepareTaskAttachments(message, client.room);
  // The phone still has the files and sends the message again with them inside.
  if (!prepared.ok) { await reply('rejected', ATTACHMENT_MISSING_ERROR); return true; }
  const job = directJob(message, prepared.attachments);
  if (!job) { await reply('rejected', NOT_QUEUED); return true; }
  if (inbox.stage(job, peer) === 'conflict') { await reply('rejected', NOT_QUEUED); return true; }
  prepared.release();
  return arrived();
}

/**
 * Cancels a held message or releases it with Send now, under the lock its start is recorded with: the request
 * either finds the message started, or comes first and the worker sorts the queue again.
 */
export function controlQueuedJob(request: TaskQueueControl, context: {
  inbox: TaskDispatchInbox; order: TaskQueueOrder; peer: string;
}): TaskQueueControlResult {
  const { inbox, order, peer } = context, { jobId, action } = request;
  const answer = (reason?: string): TaskQueueControlResult => ({ type: 'task.queue.control.result',
    requestId: request.requestId, jobId, action, phase: reason ? 'refused' : 'completed',
    ...(reason ? { reason } : {}), createdAt: Date.now() });
  try {
    return order.update(current => {
      if (inbox.ownerOf(jobId) !== peer) return { result: answer('missing') };
      const phase = inbox.status(jobId)?.phase;
      if (phase === 'cancelled') return { result: answer(action === 'cancel' ? undefined : 'missing') };
      if (phase !== 'staged') return { result: answer(phase === 'rejected' ? 'missing' : 'started') };
      const record = inbox.get(jobId);
      if (action === 'release' && record.job.deliveryMode === 'immediate') return { result: answer() };
      if (!movable(record) && (record.claimId || action === 'release')) return { result: answer('started') };
      if (action === 'release') {
        return inbox.release(jobId) ? { places: current.places, result: answer() } : { result: answer('started') };
      }
      if (!inbox.transition(jobId, 'cancelled')) return { result: answer('started') };
      inbox.retire(jobId);
      // Writing the places moves the order's revision on, so a pass that already read this job does not start it.
      return { places: Object.fromEntries(Object.entries(current.places).filter(([id]) => id !== jobId)), result: answer() };
    });
  } catch { return answer('unavailable'); }
}
