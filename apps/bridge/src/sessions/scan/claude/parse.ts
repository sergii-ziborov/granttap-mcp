import { closeSync, openSync, readSync, statSync } from "node:fs";
import { mergeRecordedClaudeUsage, recordedClaudeUsageIsCurrent } from './recorded-usage';
import { basename } from "node:path";
import type { ChildThreadInfo, SessionInfo } from "../../../../../../packages/protocol/schema";
import { aggregateChildThreads, childTitle } from "../../support/child-threads";
import { plainPreview } from '../../plain-preview';
import { rememberCapabilityObservation } from "../../telemetry";
import { withMidTurnMessage } from "./mid-turn-message";
import { claudeWaits, observeClaudeTurn, withClaudeWaits, type ClaudeTurnClock } from "./turn-state";
import { claudeContextReport } from "../../context-usage";
import { claudeCompactionOf, compactedContext, noteCompaction, type SeenCompactions } from "../../context-usage/compactions";
import { LIVE_MS, safeParse, stateFor, ts } from "../../support/common";
import { finishScan } from "../../cooperative-scan";
import { claudeCapabilityUsage, createClaudeCapabilityCollector } from "./activity";
import { claudeHostUserRow, claudeTranscriptRecord, pastedImageLabel, visibleUserText } from "../../support/activity-helpers";
import { claudeChangedPaths, claudeCheckout, claudeRepositoryPaths } from "./repository-observation";
import {
  childLogsFingerprint,
  claudeChildLogPaths,
  claudeContextUsage,
  claudeSummaryCache,
  sumClaudeUsage,
} from "./shared";

import { readTranscriptRows } from "./transcript-reading";
import { readClaudeChild } from "./child-reading";
import { rememberLatestRequest } from "../../../task-activities/latest-requests";
import { createClaudeLineageCalls, promptLead, type LineageCalls, type LineageFact, type PromptLead } from "../../../started-by";
import { addTokenHour, combineTokenHours, createTokenHours, tokenHourRows, uniqueChildTokenHours,
  type TokenHour, type TokenHours } from "../../token-usage";

/** Lineage commands kept per chat, its subagents' included: the 32 the transcript reader keeps, twice over. */
const LINEAGE_CALLS = 64;

/** Claude Code's own prompts around a usage limit: a grace notice, and the continue after it reset. */
const LIMIT_PROMPT = /^(?:\[Usage limit reached; a short grace allowance remains|I hit my usage limit while you were working)/;

type ClaudeParseState = ClaudeTurnClock & {
  sessionId: string;
  cwd?: string;
  launchCwd?: string;
  branch?: string;
  model?: string;
  title?: string;
  /** The person's latest request, which names the chat on the Lock Screen card (`task-activities/latest-requests`). */
  request?: string;
  /** The name the person gave the chat in Claude; the latest one counts. */
  customTitle?: string;
  /** The name Claude generated for the chat; the latest one counts. */
  aiTitle?: string;
  /** The reasoning effort of the chat's latest request. */
  effort?: SessionInfo["effort"];
  /** The permission mode of the latest request the person sent on the computer, not through `claude -p`. */
  computerPermissionMode?: SessionInfo["computerPermissionMode"];
  summary?: string;
  startedAt: number;
  lastActivityAt: number;
  lastMessageAt: number;
  tokensSession: number;
  tokensLastTurn: number;
  /** `tokensSession` per clock hour and model, never published as rows. */
  tokenHours: TokenHours;
  contextTokensUsed?: number;
  contextUsage?: SessionInfo["contextUsage"];
  /** The compactions the transcript records; the newest one's size after is what the window holds. */
  compactions?: SeenCompactions;
  repositoryPaths: string[];
  changedPaths: string[];
  turnEnded: boolean;
  /** How the chat was started: `cli` at a terminal, `sdk-cli` for `claude -p`. The first record says. */
  entrypoint?: string;
  /** The opening of the first request, for finding the chat that started this one. */
  prompt?: PromptLead;
};

const CLAUDE_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

function claudeEffort(value: unknown): SessionInfo["effort"] | undefined {
  return typeof value === "string" && CLAUDE_EFFORTS.has(value) ? value as SessionInfo["effort"] : undefined;
}

const CLAUDE_PERMISSION_MODES = new Set(["default", "acceptEdits", "auto", "bypassPermissions", "dontAsk", "plan"]);

/**
 * The mode a person chose in the Claude app or terminal. GrantTap's own runs (`sdk-cli`) do not count: a phone
 * turn without a flag used to record `default` and so turned a bypass chat into one that asks.
 */
function computerPermissionMode(d: any): SessionInfo["computerPermissionMode"] | undefined {
  if (d.type !== "user" || d.entrypoint === "sdk-cli" || typeof d.permissionMode !== "string") return undefined;
  return CLAUDE_PERMISSION_MODES.has(d.permissionMode) ? d.permissionMode as SessionInfo["computerPermissionMode"] : undefined;
}

function claudeName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.replace(/\s+/g, " ").trim();
  return name ? name.slice(0, 120) : undefined;
}

function applyClaudeLine(row: any, state: ClaudeParseState): void {
  const d = withMidTurnMessage(row);
  if (!claudeTranscriptRecord(d)) return;
  observeClaudeTurn(d, state);
  if (d.isSidechain !== true) {
    state.repositoryPaths.push(...claudeRepositoryPaths(d));
    state.changedPaths.push(...claudeChangedPaths(d));
  }
  state.repositoryPaths = state.repositoryPaths.slice(-64);
  state.changedPaths = state.changedPaths.slice(-64);
  if (d.sessionId && !state.sessionId) state.sessionId = String(d.sessionId);
  if (!state.entrypoint && typeof d.entrypoint === "string") state.entrypoint = d.entrypoint;
  if (d.isSidechain !== true) {
    if (typeof d.cwd === "string" && d.cwd.trim()) {
      state.cwd = d.cwd;
      state.launchCwd ??= d.cwd;
    }
    if (typeof d.gitBranch === "string" && d.gitBranch.trim()) state.branch = d.gitBranch;
  }
  if (d.type === "custom-title") state.customTitle = claudeName(d.customTitle) ?? state.customTitle;
  // Claude records each request it sends with its settings; the latest one says what the chat runs with,
  // whether it was started on the phone or on the computer.
  if (d.type === "api-request" && d.isSidechain !== true) state.effort = claudeEffort(d.params?.output_config?.effort) ?? state.effort;
  if (d.isSidechain !== true) state.computerPermissionMode = computerPermissionMode(d) ?? state.computerPermissionMode;
  if (d.type === "ai-title") state.aiTitle = claudeName(d.aiTitle ?? d.content) ?? state.aiTitle;
  if ((d.type === "user" || d.message?.role === "user") && !claudeHostUserRow(d)
    && (!state.title || d.isSidechain !== true)) {
    const raw =
      typeof d.message?.content === "string"
        ? d.message.content
        : Array.isArray(d.message?.content)
          ? d.message.content
              .filter((b: any) => b?.type === "text" && typeof b.text === "string"
                && !pastedImageLabel(b, d.message.content))
              .map((b: any) => b.text)
              .join("\n")
          : typeof d.content === "string"
            ? d.content
            : "";
    // Named by what the person wrote, without the host's wrappers around it.
    const clean = visibleUserText(raw).replace(/\s+/g, " ").trim();
    // Claude Code's own words around a usage limit are not what the chat is about; a chat continued after
    // one was named "[Usage limit reached; a short…" or "I hit my usage limit while you…" (30 November 2026).
    if (clean && !LIMIT_PROMPT.test(clean)) {
      if (!state.title) {
        state.title = clean.slice(0, 120);
        state.prompt = promptLead(clean);
      }
      if (d.isSidechain !== true && state.sessionId) rememberLatestRequest(state.sessionId, state.request = clean.slice(0, 160));
    }
  }
  const t = ts(d.timestamp);
  if (t) {
    if (!state.startedAt || t < state.startedAt) state.startedAt = t;
    if (t > state.lastActivityAt) state.lastActivityAt = t;
    const role = d.message?.role ?? d.type;
    const content = d.message?.content ?? d.content;
    const visible = typeof content === "string" ? content.trim().length > 0
      : Array.isArray(content) && content.some((block: any) =>
        ["text", "image", "image_url", "input_image"].includes(block?.type)
          && (block.type !== "text" || typeof block.text === "string" && !!block.text.trim()));
    if (["user", "assistant"].includes(role) && visible) {
      state.lastMessageAt = Math.max(state.lastMessageAt, t);
    }
  }
  const compacted = claudeCompactionOf(d);
  if (compacted) {
    state.compactions = noteCompaction(state.compactions, compacted);
    state.contextUsage = compactedContext(compacted, "claude") ?? state.contextUsage;
    state.contextTokensUsed = compacted.postTokens ?? state.contextTokensUsed;
  }
  const usage = d?.message?.usage;
  if (usage) {
    const spent = sumClaudeUsage(usage);
    if (spent != null) {
      state.tokensSession += spent;
      state.tokensLastTurn = spent;
      addTokenHour(state.tokenHours, ts(d.timestamp), spent, d.message?.model);
    }
    state.contextTokensUsed = claudeContextUsage(usage) ?? state.contextTokensUsed;
    if (d.isSidechain !== true) state.contextUsage = claudeContextReport(usage, ts(d.timestamp) ?? 0) ?? state.contextUsage;
    // The chat's own latest answer names its model. The first one used to stay for good, so the phone's
    // header kept the old model after a change; a subagent's model and an error placeholder are not it.
    const model = typeof d.message?.model === "string" ? d.message.model.trim() : "";
    if (model && model !== "<synthetic>" && d.isSidechain !== true && d.isApiErrorMessage !== true) state.model = model;
  }
  if (d.message?.role === "assistant") {
    const content = d.message.content;
    if (typeof content === "string" && content.trim()) {
      state.summary = plainPreview(content);
    } else if (Array.isArray(content)) {
      for (const block of content) {
        if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) {
          state.summary = plainPreview(block.text);
        }
      }
    }
  }
}

type ClaudeParseResult = { session: SessionInfo; tokensSession: number; childPaths: string[]; lineage?: LineageFact } | undefined;

/**
 * What was already read from one growing transcript. It holds summaries, never message text, beside
 * the opening of the first request and the commands that start another provider (`started-by`).
 */
export type ClaudeParseProgress = {
  device: number;
  inode: number;
  offset: number;
  /** The bytes before `offset`: a rewritten log must not be continued as if it had only grown. */
  tail: Buffer;
  state: ClaudeParseState;
  capabilities: ReturnType<typeof createClaudeCapabilityCollector>;
  /** Commands the chat ran that start another provider's chat headless. */
  lineage: LineageCalls;
  children: Map<string, ClaudeChildRead>;
};

type ClaudeChildRead = { fingerprint: string; summary: ChildThreadInfo; observations: ReturnType<typeof claudeCapabilityUsage>;
  hours?: TokenHour[]; calls?: LineageFact["calls"] };

function newProgress(device: number, inode: number, fallbackSessionId: string): ClaudeParseProgress {
  const state: ClaudeParseState = {
    sessionId: "", startedAt: 0, lastActivityAt: 0, lastMessageAt: 0,
    tokensSession: 0, tokensLastTurn: 0, tokenHours: createTokenHours(), repositoryPaths: [], changedPaths: [], turnEnded: false,
  };
  return { device, inode, offset: 0, tail: Buffer.alloc(0), state, children: new Map(), lineage: createClaudeLineageCalls(),
    capabilities: createClaudeCapabilityCollector(() => ({ sessionId: state.sessionId || fallbackSessionId,
      lastActivityAt: state.lastActivityAt, cwd: state.cwd })) };
}

function continues(progress: ClaudeParseProgress | undefined, fd: number,
  stat: { dev: number; ino: number; size: number }): progress is ClaudeParseProgress {
  if (!progress || progress.device !== stat.dev || progress.inode !== stat.ino || stat.size < progress.offset) return false;
  const tail = Buffer.alloc(progress.tail.length);
  return readSync(fd, tail, 0, tail.length, progress.offset - tail.length) === tail.length && tail.equals(progress.tail);
}

function applyRow(line: string, progress: ClaudeParseProgress): boolean {
  const row = line ? safeParse(line) : null;
  if (!row) return false;
  applyClaudeLine(row, progress.state);
  progress.capabilities.add(row);
  progress.lineage.add(row);
  return true;
}

/** A subagent log is read again only when it changed, not whenever its parent chat did. */
function* readChildren(paths: string[], ownSession: SessionInfo, progress: ClaudeParseProgress,
  observations: ReturnType<typeof claudeCapabilityUsage>): Generator<void, ClaudeChildRead[]> {
  const children: ClaudeChildRead[] = [];
  for (const childPath of paths) {
    const fingerprint = childLogsFingerprint([childPath]);
    let known = progress.children.get(childPath);
    if (known?.fingerprint !== fingerprint || !recordedClaudeUsageIsCurrent(known.observations)) {
      const child = yield* readClaudeChild(childPath, ownSession);
      if (!child) continue;
      known = { fingerprint, ...child };
      progress.children.set(childPath, known);
    }
    children.push(known);
    for (const observation of known.observations) {
      rememberCapabilityObservation(observations, observation);
    }
    mergeRecordedClaudeUsage(observations, known.observations);
    yield;
  }
  return children;
}

export function parseClaudeFile(file: string): ClaudeParseResult {
  return finishScan(parseClaudeFileSteps(file));
}

export function* parseClaudeFileSteps(file: string): Generator<void, ClaudeParseResult> {
  let fileStat;
  try {
    fileStat = statSync(file);
  } catch {
    return undefined;
  }
  const cached = claudeSummaryCache.get(file);
  const cachedSessionId = cached?.session.sessionId ?? basename(file, ".jsonl");
  const childPaths = claudeChildLogPaths(file, cachedSessionId);
  const childFingerprint = childLogsFingerprint(childPaths);
  if (
    cached &&
    cached.mtimeMs === fileStat.mtimeMs &&
    cached.size === fileStat.size &&
    cached.childFingerprint === childFingerprint &&
    recordedClaudeUsageIsCurrent(cached.observations)
  ) {
    const session = {
      ...withClaudeWaits(cached.session, claudeWaits(cached.waits ?? {}, cached.turnEnded)),
      state:
        cached.session.childThreads?.some((child) => stateFor(child.lastActivityAt) === "working")
          ? "working" as const
          : cached.turnEnded ? "idle" as const : stateFor(cached.session.lastActivityAt),
      childThreads: cached.session.childThreads?.map((child) => ({
        ...child,
        state: stateFor(child.lastActivityAt),
      })),
    };
    return { session, tokensSession: cached.tokensSession, childPaths, lineage: cached.lineage };
  }
  // Taken out of the cache while in use: a parallel reader starts its own pass
  // instead of applying the same rows to this one between our slices.
  const resumable = cached?.progress as ClaudeParseProgress | undefined;
  if (cached) cached.progress = undefined;
  let progress: ClaudeParseProgress;
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return undefined;
  }
  try {
    progress = continues(resumable, fd, fileStat) ? resumable
      : newProgress(fileStat.dev, fileStat.ino, basename(file, ".jsonl"));
    yield* readTranscriptRows(fd, progress, fileStat.size, line => applyRow(line, progress));
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
  const state = progress.state;
  if (!state.sessionId || !state.lastActivityAt) return undefined;
  const ownSession: SessionInfo = {
    sessionId: state.sessionId,
    agent: "claude",
    // The chat keeps the name Claude shows for it: the person's, then Claude's, then the first message.
    title: state.customTitle ?? state.aiTitle ?? state.title,
    cwd: state.cwd,
    worktree: state.cwd ? claudeCheckout({ ...state, cwd: state.cwd }) : undefined,
    branch: state.branch,
    model: state.model,
    ...(state.effort ? { effort: state.effort } : {}),
    ...(state.computerPermissionMode ? { computerPermissionMode: state.computerPermissionMode } : {}),
    summary: state.summary,
    state: state.turnEnded ? "idle" : stateFor(state.lastActivityAt),
    startedAt: state.startedAt || state.lastActivityAt,
    lastActivityAt: state.lastActivityAt,
    ...(state.lastMessageAt ? { lastMessageAt: state.lastMessageAt } : {}),
    tokensSession: state.tokensSession,
    tokensLastTurn: state.tokensLastTurn,
    contextTokensUsed: state.contextTokensUsed,
    ...(state.contextUsage ? { contextUsage: state.contextUsage } : {}),
    ...(state.compactions ? { compaction: state.compactions } : {}),
    ...claudeWaits(state, state.turnEnded),
  };
  const actualChildPaths =
    state.sessionId === cachedSessionId ? childPaths : claudeChildLogPaths(file, state.sessionId);
  const scannedChildFingerprint = childLogsFingerprint(actualChildPaths);
  const observations = progress.capabilities.snapshot();
  const children = yield* readChildren(actualChildPaths, ownSession, progress, observations);
  const session = aggregateChildThreads(ownSession, children.map((child) => child.summary));
  const lineage = claudeLineage(state, ownSession, chatLineageCalls(progress, children), progress.lineage.launches());
  claudeSummaryCache.set(file, {
    mtimeMs: fileStat.mtimeMs,
    size: fileStat.size,
    // A child can grow between cooperative slices. Only cache the snapshot we started reading.
    childFingerprint: scannedChildFingerprint,
    session,
    tokensSession: session.tokensSession,
    observations,
    tokenHours: combineTokenHours([tokenHourRows(state.tokenHours), ...uniqueChildTokenHours(children)]),
    turnEnded: state.turnEnded,
    waits: { background: state.background, limit: state.limit },
    lineage,
    // A chat that has gone quiet gives its memory back and is read again if it returns.
    progress: Date.now() - session.lastActivityAt <= LIVE_MS ? progress : undefined,
  });
  return { session, tokensSession: session.tokensSession, childPaths: actualChildPaths, lineage };
}

/**
 * The chat's commands that start another provider headless, its subagents' included: on 30 November 2026
 * thirteen pictures a subagent made with `codex exec` stood apart on the phone, because only the chat's own
 * transcript was read for them.
 */
function chatLineageCalls(progress: ClaudeParseProgress, children: readonly ClaudeChildRead[]): LineageFact["calls"] {
  return [...progress.lineage.snapshot() ?? [], ...children.flatMap((child) => child.calls ?? [])]
    .sort((left, right) => left.startedAt - right.startedAt).slice(-LINEAGE_CALLS);
}

/** Where the chat came from, for `startedBy`: never published itself. */
function claudeLineage(state: ClaudeParseState, session: SessionInfo, calls: LineageFact["calls"],
  launches: LineageFact["launches"]): LineageFact {
  const headless = /^sdk-/.test(state.entrypoint ?? "");
  return { agent: "claude", sessionId: session.sessionId, cwd: state.launchCwd ?? session.cwd, startedAt: session.startedAt,
    ...(headless ? { headless } : {}), ...(headless && state.prompt ? { prompt: state.prompt } : {}),
    ...(calls?.length ? { calls } : {}), ...(launches?.length ? { launches } : {}) };
}
