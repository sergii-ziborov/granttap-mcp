import type { RelayClient } from '../../../../../packages/core/relay-client';
import type { TaskDispatch } from '../../../../../packages/protocol/schema';
import { completedDeliveryFailure, deliveryReceiptStatus, settleDelivery } from '../../delivery';
import { sendDeliveryReceipt } from '../../monitor/handlers/receipts';
import type { TaskDispatchInbox } from '../inbox';
import type { TaskJobRemote } from '../worker';
import { isDirectJob } from './job';

/** What the phone shows under a message this computer could not hand over, when the agent gave no reason of its own. */
const REASONS: Record<string, string> = {
  policy_denied: 'This device may no longer send messages to this computer.',
  confirmation_required: 'GrantTap restarted while handing this message to the agent. Check the chat before sending it again.',
  provider_unavailable: 'This agent is not available on the computer.',
};
const UNKNOWN = 'The agent did not take this message.';

/**
 * The relay's part for jobs no relay holds: this computer's own journal admits them, and their outcome goes to
 * the phone as the receipt an ordinary message gets. It is written down first, so a phone that was away asks and
 * hears the same. Every other job still goes through `relay`.
 */
export function directOutcomes(input: { client: RelayClient; inbox: TaskDispatchInbox; relay: TaskJobRemote }) {
  const { client, inbox, relay } = input, reasons = new Map<string, string>();
  const scopeOf = (job: TaskDispatch) => ({ room: client.room, sessionId: job.sessionId ?? '',
    peerPublicKey: inbox.get(job.jobId).peerPublicKey });
  const remote: TaskJobRemote = {
    get: async job => 'token' in job && isDirectJob(job as TaskDispatch) ? 'queued' : relay.get(job),
    claim: async (job, claimId) => isDirectJob(job) || relay.claim(job, claimId),
    finish: async (job, state, code, claimId) => {
      if (!isDirectJob(job)) return relay.finish(job, state, code, claimId);
      const scope = scopeOf(job);
      // A restart lost track of the hand-over, but the agent had already answered to this very message.
      const taken = code === 'confirmation_required' && !!deliveryReceiptStatus(job.jobId, scope)?.agentActivityAt;
      const error = state === 'completed' || taken ? undefined
        : completedDeliveryFailure(job.jobId) ?? reasons.get(job.jobId) ?? REASONS[code ?? ''] ?? UNKNOWN;
      settleDelivery(job.jobId, scope, error);
      reasons.delete(job.jobId);
      await sendDeliveryReceipt(client, job.jobId, error ? 'rejected' : 'accepted', error, job.sessionId, scope.peerPublicKey);
    },
  };
  return {
    remote,
    /** The agent is being given the message: the phone stops showing it as waiting. */
    started(job: TaskDispatch, peer: string): void {
      if (isDirectJob(job)) void sendDeliveryReceipt(client, job.jobId, 'accepted', undefined, job.sessionId, peer);
    },
    /** The agent's or this computer's own words for why it did not take the message. */
    refused(job: TaskDispatch, error: string): void { if (isDirectJob(job)) reasons.set(job.jobId, error); },
  };
}
