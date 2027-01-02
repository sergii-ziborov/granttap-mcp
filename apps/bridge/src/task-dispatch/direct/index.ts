import type { RelayClient } from '../../../../../packages/core/relay-client';
import { TaskQueueControl, type TaskQueueControlResult, type UserMessage } from '../../../../../packages/protocol/schema';

export { isDirectJob } from './job';
export { directOutcomes } from './outcomes';
export { admitQueuedMessage, controlQueuedJob } from './admission';

/** What the monitor that holds the queue does with a phone's waiting messages. */
export type DirectQueue = {
  admit: (message: UserMessage, peer: string) => Promise<boolean>;
  control: (request: TaskQueueControl, peer: string) => TaskQueueControlResult | undefined;
};
let queue: DirectQueue | undefined;

/** Only the persistent monitor holds the queue; other processes leave these messages with their sender. */
export function registerDirectQueue(handler: DirectQueue | undefined): void { queue = handler; }

/** `user.message` with `queue` from a paired phone. */
export async function handleQueuedMessage(message: UserMessage, peer: string | undefined): Promise<boolean> {
  return peer && queue ? queue.admit(message, peer) : false;
}

/** `task.queue.control` from a paired phone; one it stopped waiting for is ignored. */
export async function handleTaskQueueControl(client: RelayClient, input: TaskQueueControl,
  peer: string | undefined): Promise<boolean> {
  const parsed = TaskQueueControl.safeParse(input);
  if (!peer || !queue || !parsed.success || Math.abs(Date.now() - parsed.data.createdAt) > 120_000) return false;
  const result = queue.control(parsed.data, peer);
  if (!result) return false;
  await client.send(result, 'phone', { peerPublicKey: peer, reliable: false, urgent: true, ttlMs: 30_000 }).catch(() => {});
  return true;
}
