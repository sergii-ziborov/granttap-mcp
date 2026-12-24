import type { AgentEvent, UserAttachment, UserMessage } from "../../../../../packages/protocol/schema";
import { MAX_USER_ATTACHMENTS } from "../../../../../packages/protocol/schema";
import type { RelayClient } from "../../../../../packages/core/relay-client";
import { peekAttachment, pruneAttachments, takeAttachment } from "../../delivery/attachment-store";
import { sendSessionPayload } from "../../host/session-keys";
import { prunePreparedAttachments } from '../../reply';

export async function sendDeliveryReceipt(
  client: RelayClient,
  messageId: string,
  status: "accepted" | "rejected",
  error?: string,
  sessionId?: string,
  peerPublicKey?: string,
  agentActivityAt?: number,
): Promise<void> {
  const payload = {
    type: "delivery.receipt" as const,
    messageId,
    sessionId: sessionId?.trim() || undefined,
    status,
    error,
    receivedAt: Date.now(),
    ...(agentActivityAt ? { agentActivityAt } : {}),
  };
  const options = { ttlMs: 24 * 60 * 60_000, peerPublicKey };
  // A controller receipt is control-plane state. It remains device-encrypted,
  // and must not depend on a separately retained task-key grant arriving first.
  await (sessionId && !peerPublicKey
    ? sendSessionPayload(client, payload, sessionId, "phone", options)
    : client.send(payload, "phone", options)).catch(() => {});
}

/** The message reached this computer. False when the notice did not leave, so the caller can send it again. */
export async function sendDeliveryArrival(client: RelayClient, messageId: string, sessionId: string | undefined,
  peerPublicKey: string | undefined, receivedAt = Date.now()): Promise<boolean> {
  const payload = { type: "delivery.arrival" as const, messageId, sessionId: sessionId?.trim() || undefined, receivedAt };
  const options = { ttlMs: 24 * 60 * 60_000, peerPublicKey };
  try {
    await (sessionId && !peerPublicKey
      ? sendSessionPayload(client, payload, sessionId, "phone", options)
      : client.send(payload, "phone", options));
    return true;
  } catch { return false; }
}

export function agentEventForUserMessage(
  message: UserMessage,
  text: string,
  sessionId?: string,
  kind: "status" | "response" = "response",
): AgentEvent {
  return {
    type: "agent.event",
    text,
    requestId: message.requestId,
    kind,
    sessionId,
    originMessageId: message.messageId,
    createdAt: Date.now(),
  };
}

const ATTACHMENT_SWEEP_MS = 10 * 60_000;
let attachmentsSweptAt = 0;

/**
 * An attachment no message ever named is dropped once its time is up,
 * whether or not another one arrives: the sweep rides on the publish loop,
 * a few times an hour, instead of waiting for the next upload.
 */
export function sweepAttachments(now = Date.now()): number {
  if (now - attachmentsSweptAt < ATTACHMENT_SWEEP_MS) return 0;
  attachmentsSweptAt = now;
  return pruneAttachments(now) + prunePreparedAttachments(now);
}

/**
 * The attachments a message carries: the ones inside it, and the ones that
 * came ahead of it by id. One that never came is a rejection the phone reads
 * as "send them again, inline", not a message quietly delivered without its photo.
 */
export function resolveMessageAttachments(
  message: Pick<UserMessage, "attachments" | "attachmentRefs">,
  take: (attachmentId: string) => UserAttachment | undefined = takeAttachment,
): { ok: true; attachments: UserAttachment[] } | { ok: false; missing: string } {
  const attachments = [...(message.attachments ?? [])];
  for (const ref of message.attachmentRefs ?? []) {
    const stored = take(ref.attachmentId);
    if (!stored) return { ok: false, missing: ref.name };
    attachments.push(stored);
  }
  return { ok: true, attachments: attachments.slice(0, MAX_USER_ATTACHMENTS) };
}

/** A failed claim or pre-launch failure must leave the original files available for another attempt. */
export function prepareTaskAttachments(message: Pick<UserMessage, "attachments" | "attachmentRefs">, room: string) {
  const staged = new Set<string>();
  const resolved = resolveMessageAttachments(message, id => {
    if (staged.has(id)) return undefined;
    staged.add(id);
    return peekAttachment(id, room);
  });
  if (!resolved.ok) return resolved;
  return { ...resolved, release() {
    for (const id of staged) {
      try { takeAttachment(id, room); } catch { /* Expiry still bounds an unreleased upload. */ }
    }
    staged.clear();
  } };
}
