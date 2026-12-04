import { z } from "zod";
import {
  CapabilityName,
  CapabilityRoomId,
  CapabilitySessionId,
} from "./primitives";

export const CapabilityUsageKind = z.enum(["mcp", "skill", "cli"]);
export type CapabilityUsageKind = z.infer<typeof CapabilityUsageKind>;
export const CapabilityOutcome = z.enum(["success", "error", "cancelled", "unknown"]);
export type CapabilityOutcome = z.infer<typeof CapabilityOutcome>;

export const CapabilityResourceAttribution = z.enum([
  "measured",
  "attributed",
  "estimated",
  "unknown",
]);
export type CapabilityResourceAttribution = z.infer<typeof CapabilityResourceAttribution>;

const ResourceDuration = z.number().int().nonnegative().max(30 * 24 * 60 * 60 * 1_000);
const ResourceBytes = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const ResourceDelta = z.number().int().min(-Number.MAX_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER);

export const CapabilityResourceUsage = z.object({
  attribution: CapabilityResourceAttribution,
  cpuTimeMs: ResourceDuration.optional(),
  cpuUserMs: ResourceDuration.optional(),
  cpuSystemMs: ResourceDuration.optional(),
  rssStartBytes: ResourceBytes.optional(),
  rssEndBytes: ResourceBytes.optional(),
  peakRssBytes: ResourceBytes.optional(),
  memoryDeltaBytes: ResourceDelta.optional(),
  childPeakRssBytes: ResourceBytes.optional(),
  processCount: z.number().int().nonnegative().max(1_000_000).optional(),
  ioReadBytes: ResourceBytes.optional(),
  ioWriteBytes: ResourceBytes.optional(),
  sampleWindowMs: ResourceDuration.optional(),
}).strict();
export type CapabilityResourceUsage = z.infer<typeof CapabilityResourceUsage>;

export const CapabilityChatTarget = z.object({
  kind: z.literal("chat"),
  roomId: CapabilityRoomId,
  sessionId: CapabilitySessionId,
});
export type CapabilityChatTarget = z.infer<typeof CapabilityChatTarget>;

export const ObservedCapability = z.object({
  kind: CapabilityUsageKind,
  name: CapabilityName,
  toolName: z.string().min(1).max(240),
  commandPreview: z.string().trim().min(1).max(160).optional(),
  /** What an MCP tool or a skill was asked: its arguments in one short line, secrets removed. */
  inputPreview: z.string().trim().min(1).max(120).optional(),
  estimatedContextTokens: z.number().int().nonnegative().optional(),
  estimatedBaselineTokens: z.number().int().nonnegative().optional(),
  /** Estimated tokens of what the agent sent the tool (its arguments) and of what came back into the chat. */
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  outcome: CapabilityOutcome.default("unknown"),
  errorClass: z.string().trim().min(1).max(80).optional(),
  resource: CapabilityResourceUsage.optional(),
});
export type ObservedCapability = z.infer<typeof ObservedCapability>;

export const ActivityEntry = z.object({
  id: z.string(),
  kind: z.enum(["user", "message", "tool", "final", "status"]),
  text: z.string(),
  createdAt: z.number(),
  images: z.array(z.object({
    id: z.string().min(1).max(512), name: z.string().min(1).max(256),
    markdown: z.string().min(1).max(2400),
  })).max(32).optional(),
  attachments: z.array(z.string().max(160)).max(8).optional(),
  toolName: z.string().optional(),
  mcpServer: z.string().optional(),
  skill: z.string().optional(),
  estimatedContextTokens: z.number().int().nonnegative().optional(),
  capabilities: z.array(ObservedCapability).max(32).optional(),
  durationMs: z.number().int().nonnegative().optional(),
  childThreadId: z.string().max(256).optional(),
  outcome: CapabilityOutcome.optional(),
  errorClass: z.string().trim().min(1).max(80).optional(),
  childThreadTitle: z.string().max(160).optional(),
  childThreadDepth: z.number().int().min(1).max(16).optional(),
  /** What a file tool changed, as git counts it. */
  linesAdded: z.number().int().nonnegative().optional(),
  linesRemoved: z.number().int().nonnegative().optional(),
  /** The change itself, bounded: lines prefixed +, − or a space, secrets removed. */
  diffPreview: z.string().max(4_000).optional(),
  /** What the agent said the call was for, when the tool takes a description. */
  summary: z.string().max(200).optional(),
  callText: z.string().max(16_384).optional(),
  resultText: z.string().max(16_384).optional(),
  detailTruncated: z.boolean().optional(),
  fileChangesComplete: z.boolean().optional(),
  fileChanges: z.array(z.object({
    path: z.string().max(2048), linesAdded: z.number().int().nonnegative(),
    linesRemoved: z.number().int().nonnegative(), diff: z.string().max(16_384),
    diffTruncated: z.boolean().optional(),
    /** The nested agent that made the change; absent for the chat's own edits. */
    agentThreadId: z.string().max(256).optional(),
    agentTitle: z.string().max(160).optional(),
    /** The Git checkout, or else the folder, the file belongs to: what a list groups it under. */
    folder: z.string().max(2048).optional(),
  })).max(64).optional(),
});
export type ActivityEntry = z.infer<typeof ActivityEntry>;

export const CapabilityUsageEvent = z.object({
  sourceId: z.string().min(1).max(512),
  roomId: CapabilityRoomId.optional(),
  sessionId: CapabilitySessionId.optional(),
  agent: z.string().trim().min(1).max(80).optional(),
  kind: CapabilityUsageKind,
  name: CapabilityName,
  toolName: z.string().min(1).max(240),
  commandPreview: z.string().trim().min(1).max(160).optional(),
  inputPreview: z.string().trim().min(1).max(120).optional(),
  deepLinkTarget: CapabilityChatTarget.optional(),
  createdAt: z.number(),
  estimatedContextTokens: z.number().int().nonnegative().optional(),
  estimatedBaselineTokens: z.number().int().nonnegative().optional(),
  /** Estimated tokens of what the agent sent the tool (its arguments) and of what came back into the chat. */
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  outcome: CapabilityOutcome.default("unknown"),
  errorClass: z.string().trim().min(1).max(80).optional(),
  resource: CapabilityResourceUsage.optional(),
});
export type CapabilityUsageEvent = z.infer<typeof CapabilityUsageEvent>;
export const RemoteCapabilityUsageEvent = CapabilityUsageEvent;
export type RemoteCapabilityUsageEvent = CapabilityUsageEvent;

/**
 * What a period actually contained.
 *
 * The event list is bounded by a byte budget, so on a busy computer it holds
 * only the newest hours: counting it produced a "last 30 days" that silently
 * meant "the last eighty calls", and a capability used yesterday read as never
 * used at all. Totals are counted on the computer, where the whole period is
 * visible, and travel as a handful of rows.
 */
export const CapabilityUsageTotal = z.object({
  windowHours: z.number().int().positive().max(24 * 400),
  kind: CapabilityUsageKind,
  /** Absent for the roll-up of a whole kind. */
  name: CapabilityName.optional(),
  count: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  cancelled: z.number().int().nonnegative(),
  lastUsedAt: z.number().nonnegative(),
  /** Estimated tokens sent to and returned by the calls counted; absent before 0.8.222. */
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
}).strict();
export type CapabilityUsageTotal = z.infer<typeof CapabilityUsageTotal>;

/** Recorded usage before the recent-call transport budget is applied. */
export const CapabilityExecutionSummary = z.object({
  sessionId: z.string().trim().min(1).max(256),
  agent: z.string().trim().min(1).max(80),
  kind: z.enum(["mcp", "skill"]),
  name: CapabilityName,
  count: z.number().int().positive(),
  failures: z.number().int().nonnegative(),
  cancelled: z.number().int().nonnegative(),
  lastUsedAt: z.number().nonnegative(),
  durationMs: z.number().int().nonnegative().optional(),
  durationCount: z.number().int().nonnegative().optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  source: z.enum(["native-history", "transcript"]),
}).strict();
export type CapabilityExecutionSummary = z.infer<typeof CapabilityExecutionSummary>;

const TokenCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const TokenAgent = z.string().min(1).max(80);

/** One chat's spend in a period; its `model` is the chat's own when it names one. */
export const TokenUsageChat = z.object({
  sessionId: z.string().min(1).max(256),
  agent: TokenAgent,
  model: z.string().max(160).optional(),
  tokens: TokenCount,
}).strict();
export type TokenUsageChat = z.infer<typeof TokenUsageChat>;

/** One model's spend in a period; turns without a model name count only toward chats and totals. */
export const TokenUsageModel = z.object({
  agent: TokenAgent,
  model: z.string().min(1).max(160),
  tokens: TokenCount,
}).strict();
export type TokenUsageModel = z.infer<typeof TokenUsageModel>;

/** `tokens` is every chat's spend in the period, not only the heaviest chats listed. */
export const TokenUsageWindow = z.object({
  windowHours: z.union([z.literal(24), z.literal(168), z.literal(720)]),
  tokens: TokenCount,
  chats: z.array(TokenUsageChat).max(12),
  models: z.array(TokenUsageModel).max(16),
}).strict();
export type TokenUsageWindow = z.infer<typeof TokenUsageWindow>;

/** A clock hour with spend; `startedAt` is the hour's start in ms. */
export const TokenUsageHour = z.object({
  startedAt: z.number().nonnegative(),
  tokens: TokenCount,
}).strict();
export type TokenUsageHour = z.infer<typeof TokenUsageHour>;

/**
 * When tokens were spent and where they went, counted per clock hour from each chat's transcript.
 * Tokens are what each provider adds into a chat's `tokensSession`.
 */
export const TokenUsage = z.object({
  windows: z.array(TokenUsageWindow).max(3),
  hours: z.array(TokenUsageHour).max(25),
}).strict();
export type TokenUsage = z.infer<typeof TokenUsage>;

export const CapabilityUsageStatus = z.object({
  type: z.literal("capability.usage.status"),
  events: z.array(CapabilityUsageEvent).max(200),
  totals: z.array(CapabilityUsageTotal).max(160).optional(),
  executionSummaries: z.array(CapabilityExecutionSummary).max(128).optional(),
  /** Absent from computers before this field; see `apps/bridge/src/sessions/token-usage`. */
  tokenUsage: TokenUsage.optional(),
  generatedAt: z.number(),
});
export type CapabilityUsageStatus = z.infer<typeof CapabilityUsageStatus>;

export const McpIcon = z.object({
  src: z.string().max(180_000),
  mimeType: z.string().max(80).optional(),
  sizes: z.array(z.string().max(32)).max(8).optional(),
  theme: z.enum(["light", "dark"]).optional(),
  sourceOrigin: z.string().url().optional(),
});
export type McpIcon = z.infer<typeof McpIcon>;

export const McpServerInfo = z.object({
  name: z.string(),
  configuredEnabled: z.boolean(),
  allowed: z.boolean(),
  authStatus: z.string().optional(),
  title: z.string().max(160).optional(),
  description: z.string().max(4_000).optional(),
  websiteUrl: z.string().url().optional(),
  version: z.string().max(80).optional(),
  configDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  icons: z.array(McpIcon).max(2).optional(),
  metadataSource: z.literal("mcp").optional(),
});
export type McpServerInfo = z.infer<typeof McpServerInfo>;

export const SkillInfo = z.object({
  name: z.string(),
  description: z.string().optional(),
  allowed: z.boolean().optional(),
});
export type SkillInfo = z.infer<typeof SkillInfo>;
