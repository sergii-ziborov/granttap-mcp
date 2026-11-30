import type { z } from 'zod';
import type { RelayClient } from '../../../../../packages/core/relay-client';
import { TaskQueueEdit, TaskQueueReorder, type Payload, type TaskQueueEditResult, type TaskQueueReorderResult }
  from '../../../../../packages/protocol/schema';
import { sendSessionPayload } from '../../host/session-keys';

type Reorder = (request: TaskQueueReorder, peer: string) => TaskQueueReorderResult | undefined;
type Edit = (request: TaskQueueEdit, peer: string) => TaskQueueEditResult | undefined;
let reorder: Reorder | undefined;
let edit: Edit | undefined;

/** The persistent monitor that holds the queue answers reorders; other processes leave them unhandled. */
export function registerTaskQueueReorder(handler: Reorder | undefined): void { reorder = handler; }

/** The persistent monitor that holds the queue answers edits; other processes leave them unhandled. */
export function registerTaskQueueEdit(handler: Edit | undefined): void { edit = handler; }

/**
 * A request older than two minutes is ignored: the phone stopped waiting long before and put back what it
 * showed. The answer goes only to that phone, under the chat's key.
 */
async function answer<R extends { sessionId: string; createdAt: number }>(client: RelayClient, schema: z.ZodType<R>,
  input: unknown, peer: string | undefined, handle: ((request: R, peer: string) => Payload | undefined) | undefined) {
  const parsed = schema.safeParse(input);
  if (!peer || !parsed.success || !handle || Math.abs(Date.now() - parsed.data.createdAt) > 120_000) return false;
  const result = handle(parsed.data, peer);
  if (!result) return false;
  await sendSessionPayload(client, result, parsed.data.sessionId, 'phone', {
    peerPublicKey: peer, reliable: false, urgent: true, ttlMs: 30_000,
  }).catch(() => {});
  return true;
}

/** `task.queue.reorder` from a paired phone. */
export function handleTaskQueueReorder(client: RelayClient, input: TaskQueueReorder, peer: string | undefined): Promise<boolean> {
  return answer(client, TaskQueueReorder, input, peer, reorder);
}

/** `task.queue.edit` from a paired phone. */
export function handleTaskQueueEdit(client: RelayClient, input: TaskQueueEdit, peer: string | undefined): Promise<boolean> {
  return answer(client, TaskQueueEdit, input, peer, edit);
}
