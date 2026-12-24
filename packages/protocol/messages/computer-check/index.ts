import { z } from "zod";
import { AgentId } from "../primitives";
import { MachineLoad } from "../machine";
import { ProviderAccountUsage } from "../mesh/catalog/provider";
import { SessionActivity, SessionState } from "../sessions";

const RequestId = z.string().uuid();
/** Opaque: the same value means the chat's window has not changed since it was read. */
const ChatRevision = z.string().regex(/^[a-f0-9]{16}$/);

/** Chats one `chats.read` may name, and rows one check carries. */
export const MAX_CHECKED_CHATS = 64;
export const MAX_READ_CHATS = 32;

/** A phone's regular question to one computer: are you there, and what is going on. */
export const ComputerCheck = z.object({
  type: z.literal("computer.check"),
  requestId: RequestId,
  createdAt: z.number(),
});
export type ComputerCheck = z.infer<typeof ComputerCheck>;

/** A chat of the live list as it stands now. Titles, models and settings stay in `sessions.status`. */
export const CheckedChat = z.object({
  sessionId: z.string().min(1).max(256),
  agent: AgentId,
  state: SessionState,
  lastActivityAt: z.number(),
  tokensSession: z.number().nonnegative(),
  contextTokensUsed: z.number().nonnegative().optional(),
  revision: ChatRevision.optional(),
});
export type CheckedChat = z.infer<typeof CheckedChat>;

/** One small answer built from what the computer already holds: it never waits for a scan. */
export const ComputerCheckResult = z.object({
  type: z.literal("computer.check.result"),
  requestId: RequestId,
  endpointId: z.string().min(1).max(256),
  machine: z.string(),
  /** Absent for the first seconds after a start, before anything was measured. */
  load: MachineLoad.optional(),
  /** Coding agents installed here. */
  agents: z.array(z.object({ agent: AgentId, version: z.string().max(64).optional() })).max(16),
  /** What is left of each account's limits. */
  usage: z.array(ProviderAccountUsage).max(16),
  /** Running chats first. Absent until the computer has read its chat list. */
  chats: z.array(CheckedChat).max(MAX_CHECKED_CHATS).optional(),
  generatedAt: z.number(),
});
export type ComputerCheckResult = z.infer<typeof ComputerCheckResult>;

/** The current windows of several chats in one request. */
export const ChatsRead = z.object({
  type: z.literal("chats.read"),
  requestId: RequestId,
  /** `revision` is the one the phone holds; an unchanged chat is not sent again. */
  chats: z.array(z.object({ sessionId: z.string().min(1).max(256), revision: ChatRevision.optional() }))
    .min(1).max(MAX_READ_CHATS),
  /** The person has these chats on the screen. */
  open: z.boolean().optional(),
  createdAt: z.number(),
});
export type ChatsRead = z.infer<typeof ChatsRead>;

export const ChatsReadResult = z.object({
  type: z.literal("chats.read.result"),
  requestId: RequestId,
  chats: z.array(z.object({ revision: ChatRevision, activity: SessionActivity })).max(MAX_READ_CHATS),
  unchanged: z.array(z.string().max(256)).max(MAX_READ_CHATS),
  /** Did not fit in this answer: ask for these again. */
  remaining: z.array(z.string().max(256)).max(MAX_READ_CHATS),
  /** Not on this computer. */
  missing: z.array(z.string().max(256)).max(MAX_READ_CHATS),
  generatedAt: z.number(),
});
export type ChatsReadResult = z.infer<typeof ChatsReadResult>;
