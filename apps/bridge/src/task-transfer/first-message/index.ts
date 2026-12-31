import { join } from 'node:path';
import { CodingAgent, UserMessage } from '../../../../../packages/protocol/schema';
import type { PeerTaskTransfer } from '../../../../../packages/protocol/task-network';
import { configDir, loadConfig, machineConfigPath } from '../../config';
import type { NativeQueueScope } from '../../task-dispatch';
import { transferDigest } from '../persistence';
import type { PreparedTransfer } from '../records';

export type FirstMessage = NonNullable<PeerTaskTransfer['forward']>;
export type FirstMessageQueue = (scope: NativeQueueScope, operation: UserMessage, notBefore: number,
  createdAt: number) => Promise<unknown>;

/**
 * Puts the person's first message into the prepared chat's own queue; the monitor delivers it like one sent
 * from the phone. `origin` names what asked for it, so asking again finds the same message and starts nothing twice.
 */
export async function queueFirstMessage(row: PreparedTransfer, message: FirstMessage, origin: string,
  notBefore = row.acceptedAt, queue: FirstMessageQueue = submitDurably): Promise<void> {
  const provider = CodingAgent.parse(row.capsule.targetProvider);
  // The request's own time may be weeks old after an offline computer reconnects.
  // The durable preparation time makes the message fresh and the same on every attempt.
  const createdAt = row.acceptedAt;
  const operation = UserMessage.parse({ type: 'user.message', messageId: origin, projectId: row.projectId,
    sessionId: row.sessionId, agent: provider, cwd: row.workspace, text: message.text, createdAt,
    ...(message.attachments?.length ? { attachments: message.attachments } : {}),
    model: message.model ?? row.capsule.targetModel, effort: message.effort });
  await queue({ projectId: row.projectId, taskId: row.capsule.taskId, sessionId: row.sessionId, provider },
    operation, Math.max(notBefore, createdAt), createdAt);
}

/** One id per request for a move, from what already names that request. */
export function firstMessageId(kind: 'peer' | 'move', request: string): string {
  return `${kind}-first-${transferDigest(request).slice(0, 48)}`;
}

async function submitDurably(...input: Parameters<FirstMessageQueue>): Promise<unknown> {
  const { NativeTaskQueueSender } = await import('../../task-dispatch');
  const sender = new NativeTaskQueueSender({ root: join(configDir(), 'native-task-queue'), config: loadConfig(machineConfigPath()) });
  try { return await sender.submit(...input); }
  catch (error) {
    if (!sender.hasStaged(...input)) throw error;
    // The persistent sender owns this exact message now, including retries.
    return { durable: true };
  }
}
