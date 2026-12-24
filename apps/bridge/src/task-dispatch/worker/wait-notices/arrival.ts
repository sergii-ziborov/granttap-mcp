import type { RelayClient } from '../../../../../../packages/core/relay-client';
import type { TaskDispatch } from '../../../../../../packages/protocol/schema';
import { sendDeliveryArrival } from '../../../monitor/handlers/receipts';
import type { TaskDispatchInbox } from '../../inbox';

/**
 * Tells the phone that its message is on this computer, while the chat keeps it waiting.
 *
 * The relay repeats its offer until a claim, so one notice that left is enough. A notice that was lost (a dropped
 * connection, a restart for an update in the same minute) is sent again on the next offer, with the time the
 * message really came: the phone showed "Computer receipt not confirmed" for a message that waited here.
 * A follow-up written before its chat existed arrives too.
 */
export function arrivalNotices(client: RelayClient, inbox: Pick<TaskDispatchInbox, 'status' | 'get'>, ownPublicKey: string) {
  const told = new Set<string>();
  return (job: TaskDispatch, peer: string): void => {
    const operation = job.operation;
    if (operation.type === 'project.task.create' || !operation.messageId || told.has(job.jobId)) return;
    // Once it is claimed the delivery receipt says more than the arrival.
    if (inbox.status(job.jobId)?.phase !== 'staged') return;
    const { stagedAt } = inbox.get(job.jobId);
    told.add(job.jobId);
    if (told.size > 512) told.delete(told.values().next().value!);
    void sendDeliveryArrival(client, operation.messageId, job.sessionId, peer === ownPublicKey ? undefined : peer, stagedAt)
      .then(sent => { if (!sent) told.delete(job.jobId); });
  };
}
