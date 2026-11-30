import type { RelayClient } from '../../../../../packages/core/relay-client';
import { TaskQueueReorder, type TaskQueueReorderResult } from '../../../../../packages/protocol/schema';
import { sendSessionPayload } from '../../host/session-keys';

type Reorder = (request: TaskQueueReorder, peer: string) => TaskQueueReorderResult | undefined;
let reorder: Reorder | undefined;

/** The persistent monitor that holds the queue answers reorders; other processes leave them unhandled. */
export function registerTaskQueueReorder(handler: Reorder | undefined): void { reorder = handler; }

/**
 * `task.queue.reorder` from a paired phone. A request older than two minutes is ignored: the phone stopped
 * waiting long before and put its own order back. The answer goes only to that phone, under the chat's key.
 */
export async function handleTaskQueueReorder(client: RelayClient, input: TaskQueueReorder,
  peer: string | undefined): Promise<boolean> {
  const parsed = TaskQueueReorder.safeParse(input);
  if (!peer || !parsed.success || !reorder || Math.abs(Date.now() - parsed.data.createdAt) > 120_000) return false;
  const result = reorder(parsed.data, peer);
  if (!result) return false;
  await sendSessionPayload(client, result, parsed.data.sessionId, 'phone', {
    peerPublicKey: peer, reliable: false, urgent: true, ttlMs: 30_000,
  }).catch(() => {});
  return true;
}
