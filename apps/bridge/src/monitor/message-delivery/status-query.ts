import { join } from 'node:path';
import type { RelayClient } from '../../../../../packages/core/relay-client';
import type { DeliveryReceiptQuery } from '../../../../../packages/protocol/schema';
import { configDir } from '../../config/runtime/paths';
import { deliveryReceiptStatus } from '../../delivery';
import { readDispatchArrival } from '../../task-dispatch';
import { sendDeliveryArrival, sendDeliveryReceipt } from '../handlers/receipts';

export async function handleDeliveryReceiptQuery(client: RelayClient, query: DeliveryReceiptQuery,
  peerPublicKey?: string): Promise<boolean> {
  if (!peerPublicKey) return true;
  const scope = { room: client.room, peerPublicKey, sessionId: query.sessionId };
  const receipt = deliveryReceiptStatus(query.messageId, scope);
  if (receipt) {
    await sendDeliveryReceipt(client, query.messageId, receipt.status, receipt.error, query.sessionId, peerPublicKey, receipt.agentActivityAt);
    return true;
  }
  const arrival = readDispatchArrival(join(configDir(), 'task-dispatch'), { ...scope, messageId: query.messageId });
  if (arrival) await sendDeliveryArrival(client, query.messageId, arrival.sessionId, peerPublicKey, arrival.receivedAt);
  return true;
}
