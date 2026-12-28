import { AgentIntegrationStatus } from "../provider-hooks";
import { TaskTransferNotice } from "../../task-transfer";
import { z } from "zod";
import { CodingAgent } from "../primitives";
import { ActivityEntry, McpServerInfo, SkillInfo } from "../capabilities";
import { SessionContextUsage } from "./context";
import { SessionCompaction } from "./compaction";
import { SessionWorkingTree } from "./working-tree";
import { ClaudePermissionMode } from "./configuration";
import { AgentAccountId, AgentAccountSummary, MAX_AGENT_ACCOUNTS } from "../device/agent-accounts";
export { SessionContextUsage } from "./context";
export * from "./compaction";
import {
  AgentId,
  AutoAcceptLevel,
  CapabilityName,
  CapabilitySessionId,
} from "../primitives";

export const SessionState = z.enum(["working", "waiting", "idle"]);
export type SessionState = z.infer<typeof SessionState>;

export const AgentAccess = z.enum(["read-only", "workspace", "full"]);
export type AgentAccess = z.infer<typeof AgentAccess>;

/** A picture the computer kept for a chat or a helper run, read with `session.image.query`. */
export const KeptPicture = z.object({
  id: z.string().min(1).max(512), name: z.string().min(1).max(256),
  markdown: z.string().min(1).max(2400),
});
export type KeptPicture = z.infer<typeof KeptPicture>;

export const ChildThreadInfo = z.object({
  threadId: z.string().max(256),
  parentThreadId: z.string().max(256),
  title: z.string().max(160).optional(),
  agentName: z.string().max(160).optional(),
  /**
   * Set when the conversation is a short helper run the chat started, not one of its own agents:
   * `image-generation`. A value this reader does not know is still a helper run.
   */
  kind: z.string().min(1).max(40).optional(),
  /**
   * Pictures a helper run made, kept by the computer after the run's folder is gone.
   * Read with `session.image.query` on the parent chat, like a message's pictures.
   */
  images: z.array(KeptPicture).max(12).optional(),
  depth: z.number().int().min(1).max(16),
  state: SessionState,
  startedAt: z.number(),
  lastActivityAt: z.number(),
  tokensSession: z.number().nonnegative(),
  tokensLastTurn: z.number().nonnegative(),
});
export type ChildThreadInfo = z.infer<typeof ChildThreadInfo>;

export const SessionActivity = z.object({
  type: z.literal("session.activity"),
  sessionId: z.string(),
  agent: AgentId,
  state: SessionState,
  /** Set when the entries are one agent conversation of the chat, not its window. */
  threadId: z.string().max(256).optional(),
  entries: z.array(ActivityEntry),
  generatedAt: z.number(),
  history: z.object({
    cursor: z.string().max(512).optional(), hasMore: z.boolean(),
    requestedCursor: z.string().max(512).optional(),
  }).optional(),
});
export type SessionActivity = z.infer<typeof SessionActivity>;

export const SessionKeyGrant = z.object({
  type: z.literal("session.key.grant"),
  sessionId: z.string(),
  key: z.string().min(43).max(44),
  purpose: z.enum(["session", "task", "project"]).optional(),
  createdAt: z.number(),
});
export type SessionKeyGrant = z.infer<typeof SessionKeyGrant>;

export const SessionSealed = z.object({
  type: z.literal("session.sealed"),
  sessionId: z.string(),
  nonce: z.string(),
  box: z.string(),
  createdAt: z.number(),
});
export type SessionSealed = z.infer<typeof SessionSealed>;

export const SessionUsageLimit = z.object({
  resetsAt: z.number().int().positive(),
  window: z.string().max(40).optional(),
  /** Whether this computer will continue the chat itself once the limit resets; on unless turned off. */
  autoContinue: z.boolean().optional(),
});
export type SessionUsageLimit = z.infer<typeof SessionUsageLimit>;

/**
 * The chat's queued phone messages wait on this computer for its usage limit (`usage_limit`) until about
 * `until`: the reset, or the computer's next try after a refusal. Send now still goes at once.
 */
export const SessionQueueHold = z.object({
  reason: z.literal('usage_limit'),
  until: z.number().int().positive(),
}).strict();
export type SessionQueueHold = z.infer<typeof SessionQueueHold>;

/**
 * The chat's last turn ended on the provider's error instead of an answer. `reason` is for the phone
 * to word and may take values this reader does not know: `usage_limit`, `rate_limit`,
 * `context_window`, `sign_in`, `service`, `error`. `message` is the provider's own sentence without
 * links. A new turn clears it.
 */
export const SessionStopped = z.object({
  reason: z.string().regex(/^[a-z][a-z_]{0,39}$/),
  message: z.string().min(1).max(300).optional(),
  at: z.number().int().positive(),
}).strict();
export type SessionStopped = z.infer<typeof SessionStopped>;

/**
 * The chat that started this one, when this chat is one another chat ran headless from its shell
 * (`codex exec`, `claude -p`, a headless Grok run) and is a chat in its own right. The parent may be
 * on another computer, or gone; the phone decides how to show it.
 */
export const SessionStartedBy = z.object({
  agent: CodingAgent,
  sessionId: z.string().regex(/^[A-Za-z0-9._-]{8,128}$/),
}).strict();
export type SessionStartedBy = z.infer<typeof SessionStartedBy>;

export const SessionInfo = z.object({
  creationOrigins: z.array(z.object({ originId: z.string().min(1).max(180),
    controllerPublicKey: z.string().min(1).max(180) }).strict()).max(32).optional(),
  startedBy: SessionStartedBy.optional(),
  transfer: TaskTransferNotice.optional(),
  sessionId: z.string(),
  agent: AgentId,
  /** The extra account the chat belongs to (its transcript's folder, or the pod it was recorded in); absent for the default. */
  account: AgentAccountId.optional(), accountLabel: z.string().max(40).optional(),
  projectId: z.string().max(128).optional(),
  taskId: z.string().max(128).optional(),
  computerId: z.string().max(128).optional(),
  title: z.string().optional(),
  cwd: z.string().optional(),
  branch: z.string().optional(),
  worktree: z.string().max(1_024).optional(),
  model: z.string().optional(),
  /** Explicit native turn setting, absent when the provider has not reported it. */
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']).optional(),
  /** Claude: the mode last chosen for this chat on the computer; GrantTap's turns keep it (`./configuration`). */
  computerPermissionMode: ClaudePermissionMode.optional(),
  summary: z.string().optional(),
  accessLevel: AgentAccess.optional(),
  state: SessionState,
  startedAt: z.number(),
  lastActivityAt: z.number(),
  /** Timestamp of a visible user or assistant message; absent when no message timestamp is known. */
  lastMessageAt: z.number().optional(),
  /** An explicit provider turn start that has not been followed by a turn end. */
  activeTurnStartedAt: z.number().finite().positive().optional(),
  responseDelay: z.object({ since: z.number().finite().positive(), restartSuggested: z.boolean() }).strict().optional(),
  tokensSession: z.number(),
  tokensLastTurn: z.number(),
  contextTokensUsed: z.number().optional(),
  contextWindow: z.number().optional(),
  contextUsage: SessionContextUsage.optional(),
  /** How often the chat's context was compacted, the newest one, and when GrantTap compacts it by itself. */
  compaction: SessionCompaction.optional(),
  mcpServers: z.array(McpServerInfo).optional(),
  skills: z.array(SkillInfo).optional(),
  childThreads: z.array(ChildThreadInfo).max(32).optional(),
  shellAllowed: z.boolean().optional(),
  /** Held from the phone: its tool calls are refused until it is resumed. */
  paused: z.boolean().optional(),
  /** The turn ended while background work it started still runs; the chat resumes itself when it finishes. */
  backgroundTasks: z.number().int().min(1).max(32).optional(),
  /** The subscription refused the chat's last request until `resetsAt`. */
  usageLimit: SessionUsageLimit.optional(),
  stopped: SessionStopped.optional(),
  queueHold: SessionQueueHold.optional(),
  /**
   * Pictures the chat's own answer saved in its working folder, kept by the computer. Read with
   * `session.image.query` on this chat or on the chat that started it (`startedBy`).
   */
  images: z.array(KeptPicture).max(12).optional(),
  /** The working folder's uncommitted state when it is a Git checkout (`./working-tree.ts`). */
  workingTree: SessionWorkingTree.optional(),
  /**
   * Every finished chat this one started headless, however long ago, counted here instead of listed:
   * all of them (`finished`), those that stopped on an error (`stopped`, a limit among them), those a
   * usage or rate limit stopped (`limited`, added after MCP 0.8.193), those that saved a picture, and the newest
   * one's time. The newest few stay rows of their own, and are counted here too.
   */
  startedChildren: z.object({
    finished: z.number().int().nonnegative(), stopped: z.number().int().nonnegative(),
    limited: z.number().int().nonnegative().optional(),
    pictures: z.number().int().nonnegative(), lastAt: z.number().nonnegative(),
  }).strict().optional(),
});
export type SessionInfo = z.infer<typeof SessionInfo>;

export { AgentIntegrationStatus } from "../provider-hooks";

/**
 * The phone asks this computer to run one tool's own updater. The tool is the
 * only choice the phone makes; the command is the helper's, fixed per install.
 */
export const ToolUpdate = z.object({
  type: z.literal("tool.update"),
  agent: CodingAgent,
  requestId: z.string().trim().min(1).max(128),
  createdAt: z.number(),
});
export type ToolUpdate = z.infer<typeof ToolUpdate>;

export const ToolUpdateResult = z.object({
  type: z.literal("tool.update.result"),
  agent: CodingAgent,
  requestId: z.string().trim().min(1).max(128),
  ok: z.boolean(),
  before: z.string().max(64).optional(),
  after: z.string().max(64).optional(),
  command: z.string().max(200).optional(),
  message: z.string().max(1_000),
  output: z.string().max(4_000).optional(),
  createdAt: z.number(),
});
export type ToolUpdateResult = z.infer<typeof ToolUpdateResult>;

export const ProviderRuntimeSettings = z.object({ claude: z.boolean(), codex: z.boolean(), cursor: z.boolean(), grok: z.boolean() })
  .strict();
export type ProviderRuntimeSettings = z.infer<typeof ProviderRuntimeSettings>;

export const SessionsStatus = z.object({
  type: z.literal("sessions.status"),
  machine: z.string(),
  sessions: z.array(SessionInfo),
  history: z.array(SessionInfo).max(200).optional(),
  tokensRecent: z.number().optional(),
  tokenWindowHours: z.number().optional(),
  tokensAllTime: z.number().optional(),
  gatingEnabled: z.boolean().optional(),
  excludedSessions: z.array(z.string()).optional(),
  autoAcceptDefault: AutoAcceptLevel.optional(),
  autoAcceptBySession: z.record(z.string(), AutoAcceptLevel).optional(),
  autoAcceptByProject: z.record(z.string(), AutoAcceptLevel).optional(),
  autoAcceptPaused: z.boolean().optional(),
  providerSettings: ProviderRuntimeSettings.optional(),
  antigravityAvailable: z.boolean().optional(),
  /** Kimi Code CLI is installed and on here (0.8.255+). */
  kimiAvailable: z.boolean().optional(),
  meshEnabled: z.boolean().optional(),
  contextCompilerEnabled: z.boolean().optional(),
  configRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  instanceEpoch: z.string().trim().min(8).max(128).optional(),
  agents: z.array(AgentIntegrationStatus).optional(),
  /** Extra agent accounts (Claude Code; Kimi Code and Antigravity pods), possibly none: always sent by a computer that supports them. */
  agentAccounts: z.array(AgentAccountSummary).max(MAX_AGENT_ACCOUNTS).optional(),
  activities: z.array(SessionActivity).optional(),
  generatedAt: z.number(),
});
export type SessionsStatus = z.infer<typeof SessionsStatus>;

/** Bounded, authenticated history pagination on the existing paired room. */
export const SessionsHistoryQuery = z.object({
  type: z.literal("sessions.history.query"),
  requestId: z.string().uuid(),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.number().int().min(1).max(40),
  /**
   * Only the runs these chats started, and the runs those started in turn, newest first: the earlier
   * runs a phone counts beneath a chat (`startedChildren`) but has no rows for. Sent by GrantTap 315 on.
   */
  startedBy: z.array(z.string().regex(/^[A-Za-z0-9._-]{8,128}$/)).min(1).max(64).optional(),
  createdAt: z.number(),
}).strict();
export type SessionsHistoryQuery = z.infer<typeof SessionsHistoryQuery>;

export const SessionsHistoryPage = z.object({
  type: z.literal("sessions.history.page"),
  requestId: z.string().uuid(),
  sessions: z.array(SessionInfo).max(40),
  nextCursor: z.string().min(1).max(512).optional(),
  hasMore: z.boolean(),
  sourceLimited: z.boolean().optional(),
  resetRequired: z.boolean().optional(),
  generatedAt: z.number(),
}).strict();
export type SessionsHistoryPage = z.infer<typeof SessionsHistoryPage>;

/**
 * Every chat this computer knows one chat started headless, newest first, so a phone can hang beneath
 * it, or leave out, a chat it keeps from before it knew: an older catalog's row or a Mesh Task. Sent
 * when the list changes, and again now and then for a phone that was away. `total` counts them all
 * when there are more than the list holds.
 */
export const SessionsChildren = z.object({
  type: z.literal("sessions.children"),
  parent: SessionStartedBy,
  children: z.array(z.string().regex(/^[A-Za-z0-9._-]{8,128}$/)).max(4_000),
  total: z.number().int().nonnegative(),
  generatedAt: z.number(),
}).strict();
export type SessionsChildren = z.infer<typeof SessionsChildren>;

export { ConfigSet, ConfigCommandResult, CortexIntegrationSet } from "./configuration";

export const SessionAccessSet = z.object({
  type: z.literal("session.access.set"),
  sessionId: z.string(),
  accessLevel: AgentAccess,
  createdAt: z.number(),
});
export type SessionAccessSet = z.infer<typeof SessionAccessSet>;

export const SessionMcpSet = z.object({
  type: z.literal("session.mcp.set"),
  sessionId: CapabilitySessionId,
  serverName: CapabilityName,
  allowed: z.boolean(),
  createdAt: z.number(),
});
export type SessionMcpSet = z.infer<typeof SessionMcpSet>;

export const SessionSkillSet = z.object({
  type: z.literal("session.skill.set"),
  sessionId: CapabilitySessionId,
  skillName: CapabilityName,
  allowed: z.boolean(),
  createdAt: z.number(),
});
export type SessionSkillSet = z.infer<typeof SessionSkillSet>;

export const SessionShellSet = z.object({
  type: z.literal("session.shell.set"),
  sessionId: CapabilitySessionId,
  allowed: z.boolean(),
  createdAt: z.number(),
});
export type SessionShellSet = z.infer<typeof SessionShellSet>;

/** Whether a chat stopped by its subscription limit is continued automatically when the limit resets. */
export const SessionAutoContinueSet = z.object({
  type: z.literal("session.autocontinue.set"),
  sessionId: CapabilitySessionId,
  enabled: z.boolean(),
  createdAt: z.number(),
}).strict();
export type SessionAutoContinueSet = z.infer<typeof SessionAutoContinueSet>;

export const SessionCompact = z.object({
  type: z.literal("session.compact"),
  sessionId: z.string(),
  createdAt: z.number(),
});
export type SessionCompact = z.infer<typeof SessionCompact>;

export const SessionCompactResult = z.object({
  type: z.literal("session.compact.result"),
  sessionId: z.string(),
  ok: z.boolean(),
  message: z.string(),
  createdAt: z.number(),
});
export type SessionCompactResult = z.infer<typeof SessionCompactResult>;

/**
 * Pause or resume one chat from the phone.
 *
 * A pause is enforced where the work happens: every tool call the chat makes
 * is refused by the provider hook until the chat is resumed, and a delivery
 * still running for it is stopped. Resuming lifts the hold; with `continue`
 * the computer also asks the agent to carry on, so "start" is one tap.
 */
/** `restart` (GrantTap MCP 0.8.226+, heartbeat `sessionRestart`): stop and kill the chat's hung run, then go on. */
export const SessionControlAction = z.enum(["pause", "resume", "restart"]);
export type SessionControlAction = z.infer<typeof SessionControlAction>;

export const SessionControl = z.object({
  type: z.literal("session.control"),
  sessionId: CapabilitySessionId,
  action: SessionControlAction,
  continue: z.boolean().optional(),
  createdAt: z.number(),
}).strict();
export type SessionControl = z.infer<typeof SessionControl>;

export const SessionControlResult = z.object({
  type: z.literal("session.control.result"),
  sessionId: z.string(),
  action: SessionControlAction,
  ok: z.boolean(),
  message: z.string().max(1_000),
  createdAt: z.number(),
}).strict();
export type SessionControlResult = z.infer<typeof SessionControlResult>;
