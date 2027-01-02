import type { Payload } from "../../../../../packages/protocol/schema";
import type { RelayClient } from "../../../../../packages/core/relay-client";
import { abandonDelivery, beginDelivery, completeDelivery,
  acknowledgeProcessingDelivery, processingDeliveryAcknowledged, completedDeliveryFailure, deliveryReceiptStatus,
  rejectCompletedDelivery } from "../../delivery";
import { sendDeliveryReceipt } from "../handlers/receipts";
import { handleUserMessage } from "../handlers/user-message";
import { retryPrelaunch } from "../../reply/prelaunch";
import { newTaskDeliveryKey } from "../../reply";
import { PHONE_RUN_LIMIT_MS } from "./acceptance";
import { queuedForMessage } from "../../task-dispatch/worker/queue-depth";

/** Receipts acknowledge durable receipt, while the correlated response is terminal. */
export async function handleInboundUserMessage(
  client: RelayClient, payload: Extract<Payload, { type: "user.message" }>,
  publish: (forceHistory?: boolean) => Promise<void>,
  peerPublicKey?: string,
  native?: { messageId: string; questionReply: true },
): Promise<boolean> {
  if (payload.requestId) return false;
  let deliveryStarted = false;
  const messageId = payload.messageId;
  if (messageId) {
    const { sessionId } = payload;
    const reserve = () => beginDelivery(messageId, Date.now(), sessionId && peerPublicKey
      ? { room: client.room, sessionId, peerPublicKey } : undefined);
    const state = sessionId ? reserve() : await retryPrelaunch(reserve, PHONE_RUN_LIMIT_MS,
      newTaskDeliveryKey(payload.agent ?? 'codex', messageId));
    if (state !== "started") {
      const acknowledged = processingDeliveryAcknowledged(messageId);
      // A crash or disk error can leave an unvalidated new-task lease behind.
      // Keep the relay copy available until validation really succeeds.
      if (!sessionId && state === "processing" && !acknowledged) return false;
      if (state === "completed" || acknowledged) {
        const failure = completedDeliveryFailure(messageId);
        void sendDeliveryReceipt(client, messageId, failure ? 'rejected' : 'accepted',
          failure, payload.sessionId, peerPublicKey, peerPublicKey && payload.sessionId
            ? deliveryReceiptStatus(messageId, { room: client.room, peerPublicKey,
              sessionId: payload.sessionId })?.agentActivityAt : undefined);
      }
      return true;
    }
    deliveryStarted = true;
  }
  try {
    const outcome = await handleUserMessage(client, payload, async () => {
      if (!payload.messageId) return;
      acknowledgeProcessingDelivery(payload.messageId);
      void sendDeliveryReceipt(client, payload.messageId, "accepted", undefined, payload.sessionId, peerPublicKey);
    }, peerPublicKey, native, async (error, afterStart) => {
      if (!payload.messageId || afterStart) return;
      rejectCompletedDelivery(payload.messageId, error);
      await sendDeliveryReceipt(client, payload.messageId, 'rejected', error, payload.sessionId, peerPublicKey);
    }, () => queuedForMessage(client.room, { sessionId: payload.sessionId, taskOriginId: payload.taskOriginId,
      peerPublicKey, messageId: payload.messageId }));
    if (payload.messageId && deliveryStarted) {
      if (outcome === "rejected") {
        if (!completedDeliveryFailure(payload.messageId)) abandonDelivery(payload.messageId);
      }
      else {
        completeDelivery(payload.messageId);
        void sendDeliveryReceipt(client, payload.messageId, "accepted", undefined, payload.sessionId, peerPublicKey);
      }
    }
    void publish().catch(() => {});
    return true;
  } catch {
    if (payload.messageId && deliveryStarted) abandonDelivery(payload.messageId);
    return false;
  }
}
