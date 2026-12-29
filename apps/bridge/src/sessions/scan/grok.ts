import { readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ActivityEntry, SessionInfo } from "../../../../../packages/protocol/schema";
import {
  classifyTool,
  estimateTokens,
  pushEntry,
} from "../support/activity-helpers";
import {
  grokSessionsRoot,
  HISTORY_RETENTION_MS,
  MAX_FILES,
  safeParse,
  stateFor,
  TOKEN_WINDOW_MS,
  ts,
  type Scan,
} from "../support/common";
import type { CapabilityObservation } from "../telemetry";
import { grokNativeActivity } from '../../providers/grok-activity';
import { grokTimeline } from '../../providers/grok-timeline';
import { grokToolCalls, grokToolCompletions, grokToolSummary, grokRecordedChanges } from '../../providers/grok-tools';
import { captureGrokConversation, readGrokConversation } from '../../providers/grok-conversation';
import { GrokCatalogCache, type GrokParsedContext } from '../../providers/grok-catalog-cache';
import { recognizeHelperRun, type HelperRunSession } from '../../helper-runs';
import { promptLead, type LineageFact } from '../../started-by';
import { addTokenHour, createTokenHours, tokenHourRows, type TokenHour } from '../token-usage';

type Summary = {
  info?: { id?: unknown; cwd?: unknown };
  generated_title?: unknown;
  session_summary?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
  current_model_id?: unknown;
  session_kind?: unknown;
  git_root_dir?: unknown;
};

const catalogCache = new GrokCatalogCache();
let activityBySession = new Map<string, ActivityEntry[]>();
let logPaths = new Map<string, string>();
let usageBySession = new Map<string, CapabilityObservation[]>();
let tokenHoursBySession = new Map<string, readonly TokenHour[]>();

function recentSummaries(root: string, limit: number): string[] {
  const found: Array<{ path: string; mtime: number }> = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 3) return;
    let entries: Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { walk(path, depth + 1); continue; }
      if (entry.name !== "summary.json" && !entry.isSymbolicLink()) continue;
      let stat;
      try { stat = statSync(path); } catch { continue; }
      if (stat.isDirectory()) walk(path, depth + 1);
      else if (entry.name === "summary.json" && Date.now() - stat.mtimeMs <= HISTORY_RETENTION_MS) {
        found.push({ path, mtime: stat.mtimeMs });
      }
    }
  };
  walk(root, 0);
  return found.sort((a, b) => b.mtime - a.mtime).slice(0, limit).map((item) => item.path);
}

function textBlocks(content: unknown): string[] {
  if (typeof content === "string") return content.trim() ? [content] : [];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    if (!block || typeof block !== "object") return [];
    const value = block as Record<string, unknown>;
    return value.type === "text" && typeof value.text === "string" ? [value.text] : [];
  });
}

function visibleRole(row: Record<string, unknown>, message: Record<string, unknown>): string {
  if (row.synthetic_reason != null || message.synthetic_reason != null) return "";
  const role = message.role ?? row.role;
  if (role != null) return String(role);
  const type = message.type ?? row.type;
  const index = message.prompt_index ?? row.prompt_index;
  if (type === "user" && (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0)) return "";
  return typeof type === "string" ? type : "";
}

function parseLog(path: string, sessionId: string, fallbackTime: number, fullText = false): GrokParsedContext {
  let lines: string[];
  let cacheable = true;
  try { lines = readFileSync(path, "utf8").split("\n"); }
  catch (error) {
    if (fullText && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw Error('The complete Grok conversation could not be read.');
    lines = []; cacheable = (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
  const entries: ActivityEntry[] = [];
  const usage: CapabilityObservation[] = [];
  const seen = new Set<string>();
  let firstUser: string | undefined;
  let lastMessageAt = 0;
  let tokens = 0;
  let lastTurn = 0;
  // Grok's history names no model per turn, and a turn without a native clock counts at the chat's last activity.
  const hours = createTokenHours();
  const timeline = grokTimeline(dirname(path));
  const completions = grokToolCompletions(dirname(path));
  let prompt: { at: number; row: number } | undefined;
  lines.forEach((line, index) => {
    const row = safeParse(line);
    if (!row) {
      if (fullText && line.trim()) throw Error('The full native Grok conversation is incomplete or still being written.');
      return;
    }
    const message = row.message && typeof row.message === "object" ? row.message : row;
    const role = visibleRole(row, message);
    if (role === "reasoning" || role === "system") return;
    const messageAt = ts(row.timestamp ?? message.timestamp);
    const legacyTime = messageAt || fallbackTime + index;
    const indexValue = message.prompt_index ?? row.prompt_index;
    const indexedUser = (message.role ?? row.role ?? message.type ?? row.type) === 'user'
      && typeof indexValue === 'number' && Number.isSafeInteger(indexValue) && indexValue >= 0;
    if (role === 'user' || indexedUser) {
      const at = messageAt || (indexedUser ? timeline.prompts.get(indexValue as number) : undefined);
      if (role === 'user' || at) prompt = at ? { at, row: index } : undefined;
    }
    const createdAt = messageAt || (prompt ? prompt.at + index - prompt.row : legacyTime);
    const dated = messageAt || prompt ? createdAt : undefined;
    const texts = textBlocks(message.content);
    if (role === "user") {
      const text = texts.join("\n").trim();
      if (text) {
        if (messageAt || prompt) lastMessageAt = Math.max(lastMessageAt, createdAt);
        firstUser ??= text.slice(0, 120);
        pushEntry({ fullText, out: entries, seen, sessionId, kind: "user", text, createdAt, ordinal: index,
          idOverride: `${sessionId}:${legacyTime}:${index}` });
        const spent = estimateTokens(text);
        tokens += spent;
        addTokenHour(hours, dated, spent);
      }
      return;
    }
    if (role !== "assistant") return;
    let turnTokens = 0;
    texts.forEach((text, block) => {
      pushEntry({ fullText, out: entries, seen, sessionId, kind: "message", text, createdAt, ordinal: index * 100 + block,
        idOverride: `${sessionId}:${legacyTime}:${index * 100 + block}` });
      turnTokens += estimateTokens(text);
    });
    if (texts.some((text) => !!text.trim()) && (messageAt || prompt)) {
      lastMessageAt = Math.max(lastMessageAt, createdAt);
    }
    grokToolCalls(message).forEach((call) => {
      const name = call.name;
      const input = call.input;
      const identity = classifyTool(name, input);
      const sourceId = call.id ?? `${sessionId}:${index}:${call.ordinal}`;
      const fileChanges = grokRecordedChanges(call, call.id ? completions.get(call.id) : undefined);
      const idOverride = call.typed ? `${sessionId}:tool:${sourceId}`
        : `${sessionId}:${legacyTime}:${index * 100 + call.ordinal}`;
      pushEntry({ fullText, out: entries, seen, sessionId, kind: "tool", text: grokToolSummary(call),
        createdAt, ordinal: index * 100 + call.ordinal,
        extras: { ...identity, ...(fileChanges.length ? { fileChanges } : {}) }, idOverride });
      usage.push({
        sourceId, sessionId, toolName: identity.toolName, createdAt,
        mcpServer: identity.mcpServer, skill: identity.skill,
        cli: identity.mcpServer || identity.skill ? undefined : true,
        estimatedContextTokens: estimateTokens(input) || undefined, outcome: "unknown",
      });
      turnTokens += estimateTokens(input);
    });
    tokens += turnTokens;
    addTokenHour(hours, dated, turnTokens);
    if (turnTokens > 0) lastTurn = turnTokens;
  });
  const last = entries.at(-1);
  if (prompt && last?.kind === 'message' && timeline.completedAt && timeline.completedAt >= last.createdAt) {
    last.kind = 'final'; last.createdAt = timeline.completedAt;
    lastMessageAt = Math.max(lastMessageAt, timeline.completedAt);
  }
  return { entries, usage, firstUser, lastMessageAt: lastMessageAt || undefined, tokens, lastTurn, cacheable,
    tokenHours: tokenHourRows(hours) };
}

/** Grok keeps the pictures a session generated beside its history. */
function madePictures(directory: string): boolean {
  try { return readdirSync(join(directory, "images")).length > 0; } catch { return false; }
}

function parseSummary(path: string): Summary | null {
  try { return JSON.parse(readFileSync(path, "utf8")) as Summary; } catch { return null; }
}

export function scanGrok(maxFiles = MAX_FILES): Scan {
  const sessions: SessionInfo[] = [];
  const helperRuns: HelperRunSession[] = [];
  const lineage: LineageFact[] = [];
  const activities = new Map<string, ActivityEntry[]>();
  const usages = new Map<string, CapabilityObservation[]>();
  const tokenHours = new Map<string, readonly TokenHour[]>();
  let tokensRecent = 0;
  const listed = recentSummaries(grokSessionsRoot(), maxFiles + 1);
  logPaths = new Map();
  const selected = new Set(listed.slice(0, maxFiles).map(path => dirname(path)));
  catalogCache.retain(selected);
  const admitted = new Set<string>();
  for (const path of listed.slice(0, maxFiles)) {
    const summary = parseSummary(path);
    if (!summary) continue;
    const directory = dirname(path);
    const sessionId = typeof summary.info?.id === "string"
      ? summary.info.id : basename(directory);
    if (!sessionId || sessionId.length > 256) continue;
    admitted.add(directory);
    let stat;
    try { stat = statSync(join(directory, "chat_history.jsonl")); } catch {
      try { stat = statSync(path); } catch { continue; }
    }
    const updatedAt = ts(summary.updated_at) || stat.mtimeMs;
    const startedAt = ts(summary.created_at) || stat.birthtimeMs || updatedAt;
    const parsed = catalogCache.read({ directory, sessionId, fallbackTime: startedAt }, {
      context: () => parseLog(join(directory, 'chat_history.jsonl'), sessionId, startedAt),
      visible: () => readGrokConversation(directory, sessionId),
    });
    const title = [summary.generated_title, summary.session_summary, parsed.firstUser]
      .find((value): value is string => typeof value === "string" && value.trim().length > 0);
    const cwd = typeof summary.info?.cwd === "string" ? summary.info.cwd : undefined;
    const live = grokNativeActivity(sessionId, directory);
    // A headless run in a folder made for it is the work of the chat that started it, not a chat.
    const helper = summary.session_kind === "headless" ? recognizeHelperRun({
      cwd, startedAt, requests: parsed.entries.filter(entry => entry.kind === "user").length,
      checkoutRoot: typeof summary.git_root_dir === "string" ? summary.git_root_dir : undefined,
      madePictures: madePictures(directory),
    }) : undefined;
    const session: SessionInfo = {
      sessionId, agent: "grok", title: title?.trim().slice(0, 120), cwd,
      model: typeof summary.current_model_id === "string" ? summary.current_model_id : undefined,
      state: live?.state ?? stateFor(updatedAt), startedAt, lastActivityAt: Math.max(updatedAt, live?.updatedAt ?? 0),
      ...(parsed.lastMessageAt ? { lastMessageAt: parsed.lastMessageAt } : {}),
      tokensSession: parsed.tokens, tokensLastTurn: parsed.lastTurn,
      contextTokensUsed: parsed.tokens,
    };
    if (helper) helperRuns.push({ session, kind: helper.kind, label: helper.label, folder: helper.folder });
    else {
      sessions.push(session);
      const headless = summary.session_kind === "headless";
      const prompt = headless ? promptLead(parsed.entries.find(entry => entry.kind === "user")?.text) : undefined;
      lineage.push({ agent: "grok", sessionId, cwd, startedAt, ...(headless ? { headless } : {}), ...(prompt ? { prompt } : {}) });
    }
    logPaths.set(sessionId, join(directory, "chat_history.jsonl"));
    activities.set(sessionId, parsed.entries);
    usages.set(sessionId, parsed.usage);
    tokenHours.set(sessionId, parsed.tokenHours ?? []);
    if (Date.now() - updatedAt <= TOKEN_WINDOW_MS) tokensRecent += parsed.tokens;
  }
  activityBySession = activities;
  catalogCache.retain(admitted);
  usageBySession = usages;
  tokenHoursBySession = tokenHours;
  return { sessions, tokensRecent, sourceLimited: listed.length > maxFiles,
    ...(helperRuns.length > 0 ? { helperRuns } : {}), lineage };
}

export function grokActivity(session: SessionInfo, fullText = false): ActivityEntry[] {
  if (!activityBySession.has(session.sessionId)) scanGrok();
  const path = logPaths.get(session.sessionId);
  if (fullText && path) {
    const native = readGrokConversation(dirname(path), session.sessionId, true);
    if (native !== undefined) return structuredClone(native);
    return parseLog(path, session.sessionId, session.startedAt, true).entries;
  }
  return activityBySession.get(session.sessionId) ?? [];
}

export async function grokConversationForTransfer(session: SessionInfo) {
  if (!logPaths.has(session.sessionId)) scanGrok();
  const path = logPaths.get(session.sessionId);
  return path ? captureGrokConversation(dirname(path), session.sessionId) : undefined;
}

/** What the last scan counted per clock hour; never scans itself. */
export function grokTokenHours(sessionId: string): readonly TokenHour[] {
  return tokenHoursBySession.get(sessionId) ?? [];
}

export function grokCapabilityUsage(session: SessionInfo): CapabilityObservation[] {
  if (!usageBySession.has(session.sessionId)) scanGrok();
  return usageBySession.get(session.sessionId) ?? [];
}
