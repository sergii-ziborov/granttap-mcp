import type { RelayClient } from '../../../../../../packages/core/relay-client';
import type { TaskDispatch } from '../../../../../../packages/protocol/schema';
import { agentEventForUserMessage } from '../../../monitor/handlers/receipts';

const labels = {
  origin: 'This message is waiting for the original task to start or finish its first turn on this computer.',
  writer: 'The Codex app on this computer is holding the chat. This message waits until it releases the chat.',
};
type WaitReason = keyof typeof labels;

/** A status belongs to the original controller and carries no claim of provider admission. */
export function queueWaitNotices(client: RelayClient, ownKey: string) {
  const recent = new Map<string, WaitReason>();
  return (job: TaskDispatch, peer: string, reason: WaitReason) => {
    const operation = job.operation;
    if (peer === ownKey || operation.type === 'project.task.create' || !operation.messageId
        || recent.get(job.jobId) === reason) return;
    recent.set(job.jobId, reason);
    if (recent.size > 512) recent.delete(recent.keys().next().value!);
    const message = operation.type === 'user.message' ? operation : { ...operation, type: 'user.message' as const };
    void client.send(agentEventForUserMessage(message, labels[reason], job.sessionId, 'status'),
      'phone', { peerPublicKey: peer, ttlMs: 15 * 60_000 }).then(() => {
      process.stderr.write(`[monitor] Queued message ${message.messageId} waiting for ${reason}.\n`);
    }).catch(() => {
      if (recent.get(job.jobId) === reason) recent.delete(job.jobId);
    });
  };
}
