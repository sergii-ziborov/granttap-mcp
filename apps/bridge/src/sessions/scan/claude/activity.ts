import { claudeMessageIdentity } from "./message-identity";
import { withMidTurnMessage } from "./mid-turn-message";
import { claudeCompactionEcho, claudeCompactionNotice } from "../../context-usage/compactions";
import { createClaudeUsageRecorder } from './recorded-usage';
import { unlistedClaudeUsage } from './unlisted-usage';
import { keptChildEntries } from './child-reading/kept-entries';
import { readFileSync, statSync } from "node:fs";
import type { ActivityEntry, ChildThreadInfo, SessionInfo } from "../../../../../../packages/protocol/schema";
import { safeParse, ts } from "../../support/common";
import { claudeHostUserRow, claudeServiceLine, claudeTranscriptRecord, classifyTool, estimateTokens, pastedImageLabel, pushEntry as appendEntry, type PushEntryInput, toolDescription, toolSummary } from "../../support/activity-helpers";
import { childEntryFields } from "../../support/child-threads";
import { diffPreviewFromInput, patchStatsByToolUse, sensitivePath, statsFromInput } from "../../support/edit-stats";
import { redactSecrets } from "../../telemetry/command-preview";
import { recordObservedWrite, writtenPaths } from "../../../mesh/observed/writes";
import type { ListedChanges } from "../../../transcript-history/recorded-edits";
import {
  activityTelemetry,
  observeCapability,
  pendingCapabilityObservation,
  rememberCapabilityObservation,
  rememberPendingCapabilityCall,
  type CapabilityObservation,
  type PendingCapabilityTool,
} from "../../telemetry";
import {
  claudeChildLogPaths,
  claudeChildLogPathsBySession,
  claudeChildSummary,
  claudeLogLines,
  claudeLogPath,
  claudeLogPathBySession,
  claudeSummaryCache,
  readLines,
} from "./shared";

function cachedClaudeCapabilityUsage(
  sessionId: string,
): CapabilityObservation[] | undefined {
  const file = claudeLogPathBySession.get(sessionId);
  if (!file) return undefined;
  const cached = claudeSummaryCache.get(file);
  if (!cached || cached.session.sessionId !== sessionId) return undefined;
  try {
    const stat = statSync(file);
    // A chat at work writes on between two passes of the catalog; the next pass counts what it added. Reading
    // its whole transcript for that took gigabytes. A transcript that shrank was replaced.
    if (stat.size < cached.size) return undefined;
  } catch {
    return undefined;
  }
  return cached.observations;
}

/** Pair Claude tool_use/tool_result rows without exposing result contents. */
export function claudeCapabilityUsage(
  session: SessionInfo,
  lines?: string[],
  sourceThreadId = session.sessionId,
): CapabilityObservation[] {
  if (!lines) {
    const cached = cachedClaudeCapabilityUsage(session.sessionId);
    if (cached) return cached;
    const path = claudeLogPath(session.sessionId);
    return path && unlistedClaudeUsage(path, () => createClaudeCapabilityCollector(() => session, sourceThreadId)) || [];
  }
  const collector = createClaudeCapabilityCollector(() => session, sourceThreadId);
  for (const line of lines) {
    const row = safeParse(line);
    if (row) collector.add(row);
  }
  return collector.snapshot();
}

type CapabilitySessionContext = Pick<SessionInfo, "sessionId" | "lastActivityAt" | "cwd">;

/** Observes one transcript row at a time, so a growing log is never read twice. */
export function createClaudeCapabilityCollector(session: () => CapabilitySessionContext,
  sourceThreadId?: string) {
  const pending = new Map<string, PendingCapabilityTool>();
  const out: CapabilityObservation[] = [];
  const recorder = createClaudeUsageRecorder();
  const remember = (observation: CapabilityObservation) => {
    recorder.remember(observation);
    rememberCapabilityObservation(out, observation);
  };
  let commandOrdinal = 0;
  return {
    add(row: any): void {
      const { sessionId, lastActivityAt, cwd } = session();
      const source = sourceThreadId ?? sessionId;
      const rowAt = ts(row.timestamp);
      // A skill the person invoked as a slash command never becomes a tool call;
      // the host writes it as a user turn. It is a skill used all the same.
      const command = slashCommandSkill(row);
      if (command) {
        commandOrdinal += 1;
        remember({
          sourceId: `${source}:command:${typeof row.uuid === "string" ? row.uuid : commandOrdinal}`,
          sessionId,
          toolName: `/${command}`,
          skill: command,
          createdAt: rowAt || lastActivityAt,
          outcome: "success",
        });
        return;
      }
      if (!Array.isArray(row.message?.content)) return;
      for (const block of row.message.content as any[]) {
        if (
          block?.type === "tool_use" &&
          typeof block.id === "string" &&
          typeof block.name === "string"
        ) {
          const item: PendingCapabilityTool = {
            sourceId: `${source}:${block.id}`,
            sessionId,
            toolName: block.name,
            input: block.input,
            createdAt: rowAt || lastActivityAt,
            cwd: cwd ?? undefined,
          };
          for (const path of writtenPaths(item.toolName, item.input)) {
            recordObservedWrite(sessionId, path, item.createdAt);
          }
          if (pendingCapabilityObservation(item)) {
            rememberPendingCapabilityCall(pending, block.id, item);
          }
          continue;
        }
        if (block?.type !== "tool_result" || typeof block.tool_use_id !== "string") {
          continue;
        }
        const item = pending.get(block.tool_use_id);
        if (!item) continue;
        const observation =
          observeCapability(item, block.content, rowAt || item.createdAt, {
            outcome: block.is_error === true ? "error" : "success",
            errorClass: block.is_error === true ? "tool_result" : undefined,
          }, "claude") ??
          pendingCapabilityObservation(item);
        if (observation) remember(observation);
        pending.delete(block.tool_use_id);
      }
    },
    /** Calls without a result yet are reported as pending; the collector keeps waiting for them. */
    snapshot(): CapabilityObservation[] {
      const result = [...out];
      for (const item of pending.values()) {
        const observation = pendingCapabilityObservation(item);
        if (!observation) continue;
        recorder.remember(observation);
        rememberCapabilityObservation(result, observation);
      }
      recorder.finish(result, true);
      return result;
    },
  };
}

/**
 * Housekeeping commands are the terminal's own, not a skill anyone wrote:
 * counting `/clear` as a skill would put the tool's plumbing in the usage.
 */
const BUILTIN_COMMANDS = new Set([
  "clear", "compact", "help", "model", "cost", "status", "config", "doctor", "login", "logout",
  "memory", "permissions", "hooks", "mcp", "agents", "exit", "quit", "bug", "vim", "terminal-setup",
  "resume", "continue", "init", "context", "release-notes", "upgrade", "fast", "theme",
]);

/** The skill a user turn invoked as a slash command, when it is one. */
export function slashCommandSkill(row: any): string | undefined {
  if (row?.type !== "user" && row?.message?.role !== "user") return undefined;
  const content = row.message?.content;
  const text = typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.find((block: any) => block?.type === "text")?.text
      : undefined;
  if (typeof text !== "string" || !text.trimStart().startsWith("<command-name>")) return undefined;
  const name = /<command-name>\s*\/?([A-Za-z0-9][A-Za-z0-9_:.-]{0,79})\s*<\/command-name>/.exec(text)?.[1];
  if (!name || BUILTIN_COMMANDS.has(name.toLowerCase())) return undefined;
  return name;
}

/** The error a failed call answered with, as the phone shows it: secrets removed, at most this long. */
const FAILURE_TEXT_MAX = 4_000;
type ToolFailure = { text: string; truncated: boolean };

/**
 * What each failed call answered, by its call: a hook's refusal, a command's error output, a file that
 * was not there. Only failed calls: a call that worked keeps its output on the computer. A line is parsed
 * only when it reports an error, so a long transcript is not read twice.
 */
export function failedToolResults(lines: readonly string[]): Map<string, ToolFailure> {
  const failures = new Map<string, ToolFailure>();
  for (const line of lines) {
    if (!line.includes('"is_error":true')) continue;
    const content = safeParse(line)?.message?.content;
    for (const block of Array.isArray(content) ? content : []) {
      if (block?.type !== "tool_result" || block.is_error !== true || typeof block.tool_use_id !== "string") continue;
      const raw = typeof block.content === "string" ? block.content : Array.isArray(block.content)
        ? block.content.map((part: any) => typeof part?.text === "string" ? part.text : "").join("\n") : "";
      const clean = redactSecrets(raw).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
      if (clean) failures.set(block.tool_use_id, { text: clean.slice(0, FAILURE_TEXT_MAX), truncated: clean.length > FAILURE_TEXT_MAX });
    }
  }
  return failures;
}

function appendClaudeToolUse(input: {
  out: ActivityEntry[];
  seen: Set<string>;
  session: SessionInfo;
  observations: Map<string, CapabilityObservation>;
  patches: ReturnType<typeof patchStatsByToolUse>;
  childFields: ReturnType<typeof childEntryFields> | Record<string, never>;
  sourceThreadId: string;
  block: any;
  createdAt: number;
  index: number;
  blockIndex: number;
  recorded?: ReadonlyMap<string, ListedChanges>;
  failures?: ReadonlyMap<string, ToolFailure>;
}): void {
  const {
    out, seen, session, observations, patches, childFields, sourceThreadId,
    block, createdAt, index, blockIndex,
  } = input;
  const recorded = typeof block.id === "string" ? input.recorded?.get(block.id) : undefined;
  const failure = typeof block.id === "string" ? input.failures?.get(block.id) : undefined;
  const classified = classifyTool(block.name, block.input);
  const sourceId =
    typeof block.id === "string"
      ? `${sourceThreadId}:${block.id}`
      : `${sourceThreadId}:${createdAt}:${index * 100 + blockIndex}`;
  const pending: PendingCapabilityTool = {
    sourceId,
    sessionId: session.sessionId,
    toolName: String(block.name ?? "tool"),
    input: block.input,
    createdAt,
    cwd: session.cwd ?? undefined,
  };
  const observation =
    observations.get(sourceId) ?? pendingCapabilityObservation(pending);
  const patch = typeof block.id === "string" ? patches.get(block.id) : undefined;
  const toolInput = block.input as Record<string, unknown> | undefined;
  const stats = patch?.stats ?? statsFromInput(String(block.name ?? ""), block.input);
  const diffPreview = stats && !sensitivePath(toolInput?.file_path ?? toolInput?.path)
    ? patch?.preview ?? diffPreviewFromInput(String(block.name ?? ""), block.input, redactSecrets)
    : undefined;
  appendEntry({ out: out, seen: seen, sessionId: session.sessionId, kind: "tool", text: toolSummary(block.name, block.input), createdAt: createdAt, ordinal: index * 100 + blockIndex, extras: {
      ...childFields,
      ...classified,
      ...(stats ?? {}),
      ...(diffPreview ? { diffPreview } : {}),
      // What the call changed, for the chat's Files list; an agent launch carries its agent's edits.
      ...(recorded?.files.length ? { fileChanges: recorded.files } : {}),
      ...(recorded?.files.length && !recorded.complete ? { fileChangesComplete: false } : {}),
      ...(toolDescription(block.input) ? { summary: toolDescription(block.input) } : {}),
      // What went wrong, for the call's detail on the phone; a call that worked keeps its output here.
      ...(failure ? { resultText: failure.text, ...(failure.truncated ? { detailTruncated: true } : {}) } : {}),
      ...(observation
        ? activityTelemetry(observation)
        : { estimatedContextTokens: estimateTokens(block.input) }),
    }, idOverride: observation ? sourceId : undefined });
}

export function appendClaudeActivity(input: {
  out: ActivityEntry[];
  seen: Set<string>;
  session: SessionInfo;
  lines: string[];
  observations: Map<string, CapabilityObservation>;
  child?: ChildThreadInfo;
  fullText?: boolean;
  /** Recorded edits by tool call, read over the whole page; see `transcript-history/recorded-edits`. */
  recorded?: ReadonlyMap<string, ListedChanges>;
}): void {
  const pushEntry = (entry: PushEntryInput) => appendEntry({ ...entry, fullText: input.fullText });
  const { out, seen, session, lines, observations, child } = input;
  const sourceThreadId = child?.threadId ?? session.sessionId;
  const childFields = child ? childEntryFields(child) : {};
  // The size of a file change, from the patch the host wrote beside the
  // result, so a Write reads "+12 −3" and not only as a path.
  const patches = patchStatsByToolUse(lines, safeParse, redactSecrets);
  const failures = failedToolResults(lines);
  lines.forEach((line, index) => {
    const d = withMidTurnMessage(safeParse(line));
    if (!d || !claudeTranscriptRecord(d)) return;
    const createdAt = ts(d.timestamp) || session.lastActivityAt;
    const content = d.message?.content;
    // A compaction reads as one status line; the summary after it is Claude's note to itself.
    const compaction = claudeCompactionNotice(d);
    if (compaction !== undefined) {
      if (compaction) pushEntry({ out, seen, sessionId: session.sessionId, kind: "status", text: compaction, createdAt,
        ordinal: index, extras: childFields, idOverride: claudeMessageIdentity(sourceThreadId, d, line) });
      return;
    }
    if (d.type === "user" || d.message?.role === "user") {
      if (claudeHostUserRow(d)) return;
      if (claudeCompactionEcho(typeof content === "string" ? content
        : Array.isArray(content) ? content.find((block: any) => block?.type === "text")?.text : undefined)) return;
      if (typeof content === "string") {
        pushEntry({ out: out, seen: seen, sessionId: session.sessionId, kind: "user", text: content, createdAt: createdAt, ordinal: index, extras: childFields,
            idOverride: claudeMessageIdentity(sourceThreadId, d, line) });
      } else if (Array.isArray(content)) {
        content.forEach((block: any, blockIndex: number) => {
          // Tool results and system/reminder blocks are transport context, not
          // words the person typed. Only explicit visible text belongs in chat.
          if (block?.type === "image" || block?.type === "document") {
            const attachment = block.type === "image" ? "Image" : "Document";
            pushEntry({ out, seen, sessionId: session.sessionId, kind: "user", text: attachment,
              createdAt, ordinal: index * 100 + blockIndex, extras: { ...childFields, attachments: [attachment] },
              idOverride: claudeMessageIdentity(sourceThreadId, d, line, blockIndex) });
          } else if (block?.type === "text" && !pastedImageLabel(block, content)) {
            pushEntry({ out: out, seen: seen, sessionId: session.sessionId, kind: "user", text: block.text, createdAt: createdAt, ordinal: index * 100 + blockIndex, extras: childFields,
              idOverride: claudeMessageIdentity(sourceThreadId, d, line, blockIndex) });
          }
        });
      }
      return;
    }
    if (d.type !== "assistant" && d.message?.role !== "assistant") return;
    if (typeof content === "string") {
      pushEntry({ out: out, seen: seen, sessionId: session.sessionId, kind: "message", text: content, createdAt: createdAt, ordinal: index, extras: childFields,
            idOverride: claudeMessageIdentity(sourceThreadId, d, line) });
      return;
    }
    if (!Array.isArray(content)) return;
    content.forEach((block: any, blockIndex: number) => {
      if (block?.type === "text") {
        pushEntry({ out: out, seen: seen, sessionId: session.sessionId, kind: "message", text: block.text, createdAt: createdAt, ordinal: index * 100 + blockIndex, extras: childFields,
              idOverride: claudeMessageIdentity(sourceThreadId, d, line, blockIndex) });
      } else if (block?.type === "tool_use") {
        appendClaudeToolUse({
          out, seen, session, observations, patches, childFields, sourceThreadId,
          block, createdAt, index, blockIndex, recorded: input.recorded, failures,
        });
      }
    });
  });
}

export function claudeActivity(session: SessionInfo): ActivityEntry[] {
  const lines = claudeLogLines(session.sessionId);
  if (!lines) return [];
  const observations = new Map(
    claudeCapabilityUsage(session).map((item) => [item.sourceId, item]),
  );
  const out: ActivityEntry[] = [];
  const seen = new Set<string>();
  appendClaudeActivity({ out, seen, session, lines, observations });
  appendClaudeChildActivity(session, out, observations);
  // V8 sort is stable: preserve transcript order when a provider stamps a
  // whole batch with the same millisecond. Source ids are not chronological.
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Nested threads only. A chat's own transcript can be 100 MB and has a bounded
 * reader, so asking for its subagents must not read that transcript again.
 */
export function claudeChildActivity(session: SessionInfo): ActivityEntry[] {
  const file = claudeLogPathBySession.get(session.sessionId);
  const known = file ? claudeSummaryCache.get(file)?.observations ?? [] : [];
  const out: ActivityEntry[] = [];
  appendClaudeChildActivity(session, out, new Map(known.map((item) => [item.sourceId, item])));
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

function appendClaudeChildActivity(session: SessionInfo, out: ActivityEntry[],
  observations: Map<string, CapabilityObservation>): void {
  const childById = new Map(session.childThreads?.map((child) => [child.threadId, child]));
  const named = (threadId: string) => {
    const child = childById.get(threadId);
    return child ? JSON.stringify(childEntryFields(child)) : "";
  };
  const listed = new Set(out.map((entry) => entry.id));
  for (const path of claudeChildLogPathsBySession.get(session.sessionId) ?? []) {
    const entries = keptChildEntries(path, named, () => {
      // A blank keeps the row's place: the ids of calls without telemetry count rows.
      const lines = readLines(path)?.map((line) => claudeServiceLine(line) ? "" : line);
      if (!lines) return undefined;
      const inferred = claudeChildSummary(path, session.sessionId, lines);
      const child = childById.get(inferred.threadId) ?? inferred;
      const own: ActivityEntry[] = [];
      appendClaudeActivity({ out: own, seen: new Set(), session, lines, observations, child });
      return { threadId: inferred.threadId, entries: own };
    });
    for (const entry of entries) if (!listed.has(entry.id)) { listed.add(entry.id); out.push(entry); }
  }
}
