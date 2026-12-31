import type { RelayClient } from '../../../../../../packages/core/relay-client';
import type { MeshEvent } from '../../../../../../packages/protocol/schema';
import type { MeshRuntimeDependencies } from '../dependencies';
import { createHandoffFlow } from '../handoff';
import { localTaskTransfers } from '../../../task-transfer';
import { firstMessageId, queueFirstMessage, type FirstMessage } from '../../../task-transfer/first-message';
import { preparedHandoffMetadata } from '.';

/** Commit the local destination before phone publication can wait on a socket. */
export async function prepareLocalHandoff(deps: MeshRuntimeDependencies, client: RelayClient,
  event: MeshEvent, first?: FirstMessage): Promise<boolean> {
  const notifications: Parameters<MeshRuntimeDependencies['send']>[] = [];
  const flow = createHandoffFlow({ ...deps, send: async (...notification) => { notifications.push(notification); } });
  await flow.acceptHandoff(client, event);
  const accepted = notifications.some(([, payload]) => payload.type === 'mesh.event'
    && payload.eventType === 'HANDOFF_ACCEPTED');
  if (accepted && first) await startWithComment(deps, event, first);
  const request: Parameters<MeshRuntimeDependencies['send']> = [client, preparedHandoffMetadata(event),
    { ttlMs: 60 * 60_000, wake: true }];
  for (const notification of [request, ...notifications]) {
    // Both events are durable already. A transport error cannot undo the
    // prepared chat or trigger a second preparation; retained snapshots recover it.
    try { await deps.send(...notification); } catch { /* next connection publishes durable state */ }
  }
  return accepted;
}

/** The chat is ready either way: without the comment it waits for a message, as a move without one does. */
async function startWithComment(deps: MeshRuntimeDependencies, event: MeshEvent, first: FirstMessage): Promise<void> {
  try {
    const row = (deps.transfers ?? localTaskTransfers)().forEvent(event.eventId);
    if (row) await queueFirstMessage(row, first, firstMessageId('move', event.eventId), row.acceptedAt, deps.queueFirstMessage);
  } catch (error) {
    console.error(`GrantTap could not send the comment of a moved task: ${(error as Error).message}`);
  }
}
