import { statSync } from "node:fs";
import {
  codexChildSource,
  codexSummaryCache,
  effectiveCodexUsage,
  observedCodexWorktree,
  readCodexLogWindow,
  workdirsFromCodexCall,
  type CodexCandidate,
  type CodexChildSource,
} from "./shared";
import { codexCapabilityUsage } from "./activity";
import { safeParse, ts } from "../../support/common";
import { codexActiveTurnStartedAt, codexTurnState, observeCodexTurn, type CodexTurnClock } from "./turn-state";
import type { SessionInfo } from "../../../../../../packages/protocol/schema";
import { childTitle } from "../../support/child-threads";
import { visibleUserText } from "../../support/activity-helpers";
import { codexHeadRequest, isProvisionalPageTitle } from "../../support/codex-head";
import { latestCodexTurnSettings, type CodexTurnSettings } from "./turn-context";
import { heartbeatDisplayText } from '../../host-heartbeat';
import { codexContextReport } from "../../context-usage";
import { codexCompactionOf, noteCompaction, type SeenCompactions } from "../../context-usage/compactions";
import { codexRequestTitle } from '../../native-task-titles';
import { plainPreview } from '../../plain-preview';
import { createCodexLineageCalls, promptLead, type LineageCalls, type LineageFact, type PromptLead } from '../../../started-by';
import { observeCodexOutcome, stoppedFields, stoppedText, withCurrentLimit, type CodexOutcome } from './outcome';
import { pictureSavedText, savedPictures } from '../../../helper-runs/pictures/chats';
import { addTokenHour, createTokenHours, tokenHourRows, type TokenHours } from '../../token-usage';
import { visibleCodexAssistantText } from './activity/assistant-text';
import { isCodexGuardianRollout } from './rollout-identity';
import { editedWorktrees } from "../../support/repository-checkout/edit-worktrees";
import { scanCodexEditedWorktrees } from "./repository-observation/edited-worktrees";

type CodexParseState = {
  sessionId: string;
  cwd?: string;
  branch?: string;
  model?: string;
  effort?: SessionInfo['effort'];
  title?: string;
  provisionalTitle?: string;
  summary?: string;
  accessLevel?: SessionInfo["accessLevel"];
  child?: CodexChildSource;
  startedAt: number;
  lastActivityAt: number;
  lastMessageAt: number;
  tokensSession: number;
  tokensLastTurn: number;
  /** What each `token_count` added to the rollout's running total, per clock hour and turn model. */
  tokenHours: TokenHours;
  contextTokensUsed?: number;
  contextWindow?: number;
  contextUsage?: SessionInfo["contextUsage"];
  /** The compactions the rollout records. */
  compactions?: SeenCompactions;
  workdirs: string[];
  turn: CodexTurnClock;
  /** `codex exec`: started by a command, not at a terminal. */
  headless?: boolean;
  /** The opening of the first request, once it was seen; for finding the chat that started this one. */
  prompt?: PromptLead | null;
  calls: LineageCalls;
  /** How the newest turn ended, from the rows newer Codex versions write. */
  outcome: CodexOutcome;
};

/** An answer or a stop that only the newer rows carry becomes the chat's newest message. */
function noteOutcome(d: any, state: CodexParseState): void {
  const shown = observeCodexOutcome(d, state.outcome);
  if (!shown) return;
  state.summary = plainPreview(heartbeatDisplayText(shown, 'message') ?? shown);
  const t = ts(d.timestamp);
  if (t) state.lastMessageAt = Math.max(state.lastMessageAt, t);
}

/**
 * A request only an item carried names the chat when nothing else did. A stopped turn ends on the
 * stop; a headless run's picture is named by the file it saved.
 */
function finishOutcome(state: CodexParseState) {
  const request = visibleUserText(state.outcome.itemRequest);
  if (!state.title && !state.child) adoptRequestTitle(state, request);
  if (state.headless) notePrompt(state, request);
  const pictures = state.child ? [] : savedPictures(state.outcome.answer, state.cwd, state.outcome.since ?? state.startedAt);
  if (state.outcome.stopped) state.summary = plainPreview(stoppedText(state.outcome.stopped));
  else if (state.headless) state.summary = pictureSavedText(pictures, state.outcome.generated) ?? state.summary;
  return pictures;
}

/** The first visible request is the one a parent's command carried; later ones are not looked at. */
function notePrompt(state: CodexParseState, text: string | undefined): void {
  if (state.prompt === undefined && text) state.prompt = promptLead(text) ?? null;
}

function adoptRequestTitle(state: CodexParseState, text: string | undefined): void {
  const title = codexRequestTitle(text);
  if (!title) return;
  if (isProvisionalPageTitle(title)) state.provisionalTitle ??= title;
  else state.title = title;
}

function applyCodexLine(d: any, state: CodexParseState): void {
  observeCodexTurn(d, state.turn);
  state.calls.add(d);
  state.workdirs.push(...workdirsFromCodexCall(d));
  state.workdirs = state.workdirs.slice(-64);
  const t = ts(d.timestamp);
  if (t) {
    if (!state.startedAt || t < state.startedAt) state.startedAt = t;
    if (t > state.lastActivityAt) state.lastActivityAt = t;
    const eventMessage = d.type === "event_msg"
      && ["user_message", "agent_message"].includes(d.payload?.type);
    const responseMessage = d.type === "response_item"
      && d.payload?.type === "message"
      && ["user", "assistant"].includes(d.payload?.role)
      && Array.isArray(d.payload?.content) && d.payload.content.length > 0;
    if (eventMessage || responseMessage) {
      state.lastMessageAt = Math.max(state.lastMessageAt, t);
    }
  }

  if (d.type === "session_meta") {
    const p = d.payload ?? d;
    if (p?.id) state.sessionId = String(p.id);
    if (p?.cwd) state.cwd = String(p.cwd);
    if (p?.model) state.model = String(p.model);
    if (p?.git?.branch) state.branch = String(p.git.branch);
    state.headless ||= p?.originator === "codex_exec" || p?.source === "exec";
    if (typeof p?.title === "string") {
      const title = codexRequestTitle(p.title);
      if (title && !isProvisionalPageTitle(title)) state.title = title.slice(0, 120);
    }
    state.child = codexChildSource(p);
  }

  if (d.type === "turn_context") applyCodexTurnSettings(d.payload, state);

  if (d.type === "event_msg" && d.payload?.type === "user_message") {
    const text = visibleUserText(d.payload.message ?? d.payload.text);
    notePrompt(state, text);
    if (!state.title) adoptRequestTitle(state, text);
  }
  if (
    (!state.title || state.prompt === undefined) &&
    d.type === "response_item" &&
    d.payload?.type === "message" &&
    d.payload?.role === "user" &&
    Array.isArray(d.payload.content)
  ) {
    const visible = d.payload.content
      .filter((block: any) => block?.type === "input_text" || block?.type === "text")
      .map((block: any) => visibleUserText(block.text))
      .filter(Boolean)
      .join("\n");
    notePrompt(state, visible);
    if (visible && !state.title) adoptRequestTitle(state, visible);
  }

  const payload = d.payload;
  const assistantText = d.type === "event_msg" && payload?.type === "agent_message"
    ? [payload.message ?? payload.text]
    : d.type === "response_item" && payload?.type === "message" && payload.role === "assistant" && Array.isArray(payload.content)
      ? payload.content.filter((block: any) => ["output_text", "text"].includes(block?.type)).map((block: any) => block.text)
      : [];
  for (const text of assistantText) {
    const shown = visibleCodexAssistantText(text);
    const visible = heartbeatDisplayText(shown, 'message') ?? shown;
    if (visible) state.summary = plainPreview(visible);
  }

  const compacted = codexCompactionOf(d, state.contextUsage?.usedTokens);
  if (compacted) state.compactions = noteCompaction(state.compactions, compacted);
  if (d.type === "event_msg" && d.payload?.type === "token_count") {
    const info = d.payload.info ?? {};
    const total = effectiveCodexUsage(info.total_token_usage);
    const last = effectiveCodexUsage(info.last_token_usage);
    if (total != null) addTokenHour(state.tokenHours, ts(d.timestamp), total - state.tokensSession, state.model);
    if (total != null) state.tokensSession = total;
    if (last != null) state.tokensLastTurn = last;
    const input = info.last_token_usage?.input_tokens;
    if (typeof input === "number" && Number.isFinite(input)) state.contextTokensUsed = input;
    const window = info.model_context_window;
    if (typeof window === "number" && Number.isFinite(window)) state.contextWindow = window;
    state.contextUsage = codexContextReport(info, ts(d.timestamp) ?? 0) ?? state.contextUsage;
  }
}

/** A `turn_context` row's model, effort and sandbox, the chat's settings from that turn on. */
function applyCodexTurnSettings(payload: CodexTurnSettings | undefined, state: CodexParseState): void {
  if (payload?.model) state.model = String(payload.model);
  const effort = payload?.effort ?? payload?.reasoning_effort;
  state.effort = typeof effort === "string" && ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(effort)
    ? effort as SessionInfo['effort'] : undefined;
  const sandbox = payload?.sandbox_policy?.type;
  if (sandbox === "read-only") state.accessLevel = "read-only";
  if (sandbox === "workspace-write") state.accessLevel = "workspace";
  if (sandbox === "danger-full-access") state.accessLevel = "full";
}

export function parseCodexFile(file: string): CodexCandidate | undefined {
  let fileStat;
  try {
    fileStat = statSync(file);
  } catch {
    return undefined;
  }
  const last = codexSummaryCache.get(file);
  const cached = last?.dev === fileStat.dev && last.ino === fileStat.ino && last.size <= fileStat.size
    ? last : undefined;
  if (cached && cached.mtimeMs === fileStat.mtimeMs && cached.size === fileStat.size) {
    const { session } = cached.candidate;
    return {
      ...cached.candidate,
      session: withCurrentLimit({ ...session, state: codexTurnState(cached.turn, session.lastActivityAt) }),
    };
  }
  let lines: string[];
  try {
    lines = readCodexLogWindow(file);
  } catch {
    return undefined;
  }
  if (isCodexGuardianRollout(lines)) return undefined;
  const state: CodexParseState = {
    sessionId: "", startedAt: 0, lastActivityAt: 0, lastMessageAt: 0,
    tokensSession: 0, tokensLastTurn: 0, tokenHours: createTokenHours(), workdirs: [], turn: {},
    calls: createCodexLineageCalls(), outcome: {},
  };
  for (const line of lines) {
    if (!line) continue;
    const d = safeParse(line);
    if (d) { applyCodexLine(d, state); noteOutcome(d, state); }
  }
  // The window holds a long rollout's head and tail only; its latest settings row can be anywhere.
  const settings = latestCodexTurnSettings(file, fileStat.size);
  if (settings) applyCodexTurnSettings(settings, state);
  const previous = cached && cached.candidate.session.sessionId === state.sessionId ? cached.candidate : undefined;
  const head = (!state.title || (state.headless && state.prompt === undefined)) && !state.child
    ? codexHeadRequest(file, true)?.text : undefined;
  if (!state.title && !state.child) adoptRequestTitle(state, head ?? previous?.session.title);
  if (state.headless) notePrompt(state, head);
  const pictures = finishOutcome(state);
  // A growing rollout can move previously observed messages out of both windows.
  const requested = Boolean(state.title || state.provisionalTitle || head || state.prompt !== undefined
    || state.outcome.itemRequest || previous?.requested || previous?.session.summary);
  if (!state.title && state.child?.agentPath) {
    state.title = childTitle(state.child.agentPath.split('/').filter(Boolean).at(-1)?.replace(/_/g, ' '));
  }
  state.title ??= state.provisionalTitle;
  state.lastActivityAt = Math.max(state.lastActivityAt, fileStat.mtimeMs);
  state.startedAt ||= fileStat.birthtimeMs || state.lastActivityAt;
  if (!state.sessionId) state.sessionId = file.split("/").pop()?.replace(".jsonl", "") ?? "codex";
  const session: SessionInfo = {
    sessionId: state.sessionId,
    agent: "codex",
    title: state.title,
    cwd: state.cwd,
    worktree: state.cwd ? observedCodexWorktree(state.cwd, state.workdirs) : undefined,
    branch: state.branch,
    model: state.model,
    effort: state.effort,
    summary: state.summary,
    accessLevel: state.accessLevel,
    state: codexTurnState(state.turn, state.lastActivityAt),
    startedAt: state.startedAt || state.lastActivityAt,
    lastActivityAt: state.lastActivityAt,
    ...(state.lastMessageAt ? { lastMessageAt: state.lastMessageAt } : {}),
    activeTurnStartedAt: codexActiveTurnStartedAt(state.turn, previous?.session.activeTurnStartedAt),
    tokensSession: state.tokensSession,
    tokensLastTurn: state.tokensLastTurn,
    contextTokensUsed: state.contextTokensUsed,
    contextWindow: state.contextWindow,
    ...(state.contextUsage ? { contextUsage: state.contextUsage } : {}),
    ...(state.compactions ? { compaction: state.compactions } : {}),
    ...stoppedFields(state.outcome),
  };
  if (state.cwd && !state.child) Object.assign(session, { [editedWorktrees]: scanCodexEditedWorktrees(file, fileStat, state.cwd) });
  const candidate = { file, session, observations: codexCapabilityUsage(session, lines),
    child: state.child, lineage: state.child ? undefined : codexLineage(state, session),
    pictures, requested, tokenHours: tokenHourRows(state.tokenHours) };
  codexSummaryCache.set(file, {
    dev: fileStat.dev,
    ino: fileStat.ino,
    mtimeMs: fileStat.mtimeMs,
    size: fileStat.size,
    turn: state.turn,
    candidate,
  });
  return candidate;
}

/** Where the chat came from, for `startedBy`: never published itself. A forked agent is no chat. */
function codexLineage(state: CodexParseState, session: SessionInfo): LineageFact {
  const calls = state.calls.snapshot();
  const launches = state.calls.launches();
  return { agent: "codex", sessionId: session.sessionId, cwd: session.cwd, startedAt: session.startedAt,
    ...(state.headless ? { headless: true } : {}), ...(state.headless && state.prompt ? { prompt: state.prompt } : {}),
    ...(calls.length ? { calls } : {}), ...(launches.length ? { launches } : {}) };
}
