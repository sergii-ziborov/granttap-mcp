import { z } from "zod";
import { CodingAgent, QuestionDecline } from "../primitives";
import { AgentAccountId } from "../device/agent-accounts";

export const UserAttachment = z.object({
  name: z.string().min(1).max(180),
  mimeType: z.string().min(1).max(120),
  data: z.string().max(8_000_000),
});
export type UserAttachment = z.infer<typeof UserAttachment>;

/** Budget for attachments after the task and device encryption layers. */
export const MAX_ATTACHMENT_BASE64_CHARS = 16_000_000;

/** Photos, sketches and files on one message. The phone and the Mac share this. */
export const MAX_USER_ATTACHMENTS = 10;

/**
 * An attachment sent ahead of its message, as soon as it was picked, so the
 * message that follows can name it instead of carrying it.
 */
export const UserAttachmentUpload = z.object({
  type: z.literal("user.attachment"),
  attachmentId: z.string().regex(/^[A-Za-z0-9_-]{1,180}$/),
  name: z.string().min(1).max(180),
  mimeType: z.string().min(1).max(120),
  data: z.string().max(8_000_000),
  createdAt: z.number(),
});
export type UserAttachmentUpload = z.infer<typeof UserAttachmentUpload>;

export const UserAttachmentRef = z.object({
  attachmentId: z.string().regex(/^[A-Za-z0-9_-]{1,180}$/),
  name: z.string().min(1).max(180),
  mimeType: z.string().min(1).max(120),
});
export type UserAttachmentRef = z.infer<typeof UserAttachmentRef>;

/** The receipt error a phone reads as "send the attachments again, inline". */
export const ATTACHMENT_MISSING_ERROR = "attachment-missing";

/** A waiting message's place among its chat's others (a creation time), and the time it was scheduled for. */
const QueuedPlace = z.object({
  place: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  notBefore: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
}).strict();

export const UserMessage = z.object({
  type: z.literal("user.message"),
  messageId: z.string().min(1).max(180).optional(),
  /** Opt-in origin registration for follow-ups sent before a native chat ID exists. */
  taskOriginId: z.string().min(1).max(180).optional(),
  /** Changes only after an explicit controller Retry, never a transport retry. */
  retryId: z.string().min(1).max(180).optional(),
  text: z.string(),
  agent: CodingAgent.optional(),
  cwd: z.string().max(4_096).optional(),
  requestId: z.string().optional(),
  /** Explicit compatible opt-in for native question file/image replies. */
  questionReplyFormat: z.literal("attachments-v1").optional(),
  /** Not an answer: the person declines the correlated question; its text is never given to the agent. */
  questionDecline: QuestionDecline.optional(),
  sessionId: z.string().optional(),
  attachments: z.array(UserAttachment).max(MAX_USER_ATTACHMENTS).optional(),
  /** Attachments that came ahead of this message, by id. */
  attachmentRefs: z.array(UserAttachmentRef).max(MAX_USER_ATTACHMENTS).optional(),
  preferredMcp: z.string().min(1).max(180).optional(),
  skill: z.string().min(1).max(180).optional(),
  /** Project this new chat belongs to. Omitted on home compose and follow-ups. */
  projectId: z.string().trim().min(1).max(180).optional(),
  /**
   * A new chat starts in this extra account (one `sessions.status` listed in `agentAccounts`), of the message's
   * `agent`: Claude Code, or a Kimi Code or Antigravity pod. Ignored on a follow-up: a chat stays in its account.
   */
  account: AgentAccountId.optional(),
  /**
   * A new chat the phone starts for another chat ("Run in a sub-chat"): the computer links it
   * beneath that chat, as it links a run one chat started from its shell. Ignored on a follow-up.
   */
  startedBy: z.object({ agent: CodingAgent,
    sessionId: z.string().min(1).max(256) }).strict().optional(),
  model: z.string().min(1).max(120)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/).optional(),
  // Spelled out as the CLI spells them. An unknown value is refused here rather
  // than handed to the agent, and a turn that chose nothing omits the field so
  // it reaches the session exactly as it always did.
  permissionMode: z.enum([
    "acceptEdits", "auto", "bypassPermissions", "manual", "dontAsk", "plan",
  ]).optional(),
  effort: z.enum(["low", "medium", "high", "xhigh", "max", "ultra"]).optional(),
  /**
   * The message waits its turn: the computer keeps it in its durable queue and hands it over once the chat is
   * free, with or without the phone. Sent only to computers whose heartbeat says `taskQueueDirect`.
   */
  queue: QueuedPlace.optional(),
  createdAt: z.number(),
});
export type UserMessage = z.infer<typeof UserMessage>;

/** A new Project task. Not a reused user.message: no sessionId, cwd is required. */
export const TaskCreate = z.object({
  type: z.literal("project.task.create"),
  operationId: z.string().trim().min(8).max(128),
  text: z.string().min(1).max(32_000),
  cwd: z.string().min(1).max(4_096),
  /** When set, this host must already bind that folder to this Project. */
  projectId: z.string().trim().min(1).max(180).optional(),
  agent: CodingAgent.optional(),
  model: z.string().min(1).max(120)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/).optional(),
  instanceEpoch: z.string().trim().min(8).max(128).optional(),
  parentSessionId: z.string().trim().min(1).max(180).optional(),
  attachments: z.array(UserAttachment).max(MAX_USER_ATTACHMENTS).optional(),
  attachmentRefs: z.array(UserAttachmentRef).max(MAX_USER_ATTACHMENTS).optional(),
  createdAt: z.number(),
}).strict();
export type TaskCreate = z.infer<typeof TaskCreate>;

/** The pinned host confirms or withdraws its grant. Phone pending is not applied. */
export const HostGrant = z.object({
  type: z.literal("project.execution.host-grant"),
  projectId: z.string().trim().min(1).max(180),
  grant: z.enum(["applied", "unavailable"]),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  instanceEpoch: z.string().trim().min(8).max(128).optional(),
  createdAt: z.number(),
}).strict();
export type HostGrant = z.infer<typeof HostGrant>;

export const DeliveryReceipt = z.object({
  type: z.literal("delivery.receipt"),
  messageId: z.string().min(1).max(180),
  sessionId: z.string().nullish(),
  status: z.enum(["accepted", "rejected"]),
  error: z.string().max(500).optional(),
  receivedAt: z.number(),
  agentActivityAt: z.number().finite().positive().optional(),
});
export type DeliveryReceipt = z.infer<typeof DeliveryReceipt>;

/**
 * The computer holds a queued message durably, whatever its chat is doing. A type
 * of its own: earlier apps read every receipt status except "accepted" as a refusal.
 */
export const DeliveryArrival = z.object({
  type: z.literal("delivery.arrival"),
  messageId: z.string().min(1).max(180),
  sessionId: z.string().nullish(),
  receivedAt: z.number(),
});
export type DeliveryArrival = z.infer<typeof DeliveryArrival>;

/** Reads the original operation; it cannot submit or resume a provider turn. */
export const DeliveryReceiptQuery = z.object({
  type: z.literal('delivery.receipt.query'), messageId: z.string().min(1).max(180),
  sessionId: z.string().min(1).max(256), createdAt: z.number().finite(),
}).strict();
export type DeliveryReceiptQuery = z.infer<typeof DeliveryReceiptQuery>;

export const AgentEvent = z.object({
  type: z.literal("agent.event"),
  text: z.string(),
  requestId: z.string().optional(),
  /** Explicit compatible opt-in for native question file/image replies. */
  questionReplyFormat: z.literal("attachments-v1").optional(),
  /** The waiting agent accepts a declining reply to this question. */
  questionDecline: QuestionDecline.optional(),
  kind: z.enum(["question", "status", "response"]).optional(),
  queueWaitReason: z.literal("codex-writer").optional(),
  sessionId: z.string().optional(),
  agent: CodingAgent.optional(),
  projectId: z.string().min(1).max(128).optional(),
  taskId: z.string().min(1).max(128).optional(),
  computerId: z.string().min(1).max(256).optional(),
  originMessageId: z.string().nullish(),
  createdAt: z.number(),
});
export type AgentEvent = z.infer<typeof AgentEvent>;

export const SessionSubscription = z.object({
  type: z.literal("session.subscribe"),
  sessionId: z.string(),
  active: z.boolean(),
  createdAt: z.number(),
});
export type SessionSubscription = z.infer<typeof SessionSubscription>;

export const SessionEventsRequest = z.object({
  type: z.literal("session.events"),
  sessionId: z.string(),
  /** One agent conversation of the chat, in full, instead of the chat's window. */
  threadId: z.string().max(256).optional(),
  history: z.boolean().optional(),
  historyCursor: z.string().max(512).optional(),
  createdAt: z.number(),
});
export type SessionEventsRequest = z.infer<typeof SessionEventsRequest>;

export const SessionsRefresh = z.object({
  type: z.literal("sessions.refresh"),
  createdAt: z.number(),
  graphProjectId: z.string().min(1).max(128).optional(),
  graphAnalysisRequestId: z.string().min(1).max(128).optional(),
  notificationRequestId: z.string().min(1).max(256).optional(),
});
export type SessionsRefresh = z.infer<typeof SessionsRefresh>;
