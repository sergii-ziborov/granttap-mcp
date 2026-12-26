import { observeSessionExecution } from "../session-catalog/observed-state";
import { localTaskTransfers, transferHistory } from "../task-transfer";
import type { ActivityEntry, SessionActivity, SessionInfo } from "../../../../packages/protocol/schema";
import { appendCodexActivity, codexCapabilityUsage } from "../sessions/scan/codex/activity";
import { codexLogLines, codexLogPathForSession } from "../sessions/scan/codex/shared";
import { appendClaudeActivity, claudeCapabilityUsage, claudeLogPath } from "../sessions/scan/claude";
import { previousNativeLines, type WantedRows } from "./native-lines";
import { claudeServiceLine } from "../sessions/support/activity-helpers";
import { recordedFileChanges } from "./changes";
import { recordedToolDetails } from "./tool-details";
import { completedTurnChanges } from "./turn-changes";
import { claudeRecordedChanges, withCodexAgentChanges } from "./recorded-edits";
import { antigravityHistory } from "../providers/antigravity";
import { kimiHistory } from "../providers/kimi";
import { cursorActivity, cursorConversationHistory } from "../sessions/cursor";
export { nativeImageLines } from "./images";
export { nativeTranscriptImage } from './images/native';
export { nativeTranscriptEntry } from './images/advertised-entry';
export { previousNativeLines as readNativeTranscriptWindow } from './native-lines';

function boundedEntry(entry: ActivityEntry): ActivityEntry {
  const result = { ...entry };
  if (!entry.fileChanges) return result;
  result.fileChanges = [];
  let bytes = 0;
  for (const file of entry.fileChanges) {
    const preview = { ...file, diff: file.diff.slice(0, 2048),
      diffTruncated: file.diffTruncated || file.diff.length > 2048 };
    bytes += Buffer.byteLength(JSON.stringify(preview));
    if (bytes > 128 * 1024) { result.fileChangesComplete = false; break; }
    result.fileChanges.push(preview);
  }
  return result;
}

/**
 * Claude Code writes pictures and copies of its requests between the replies: the last megabyte of a busy
 * chat held two calls and no reply, so the phone showed none. A page reads on until it has a screenful.
 */
const CLAUDE_PAGE: WantedRows = { count: 80, matches: (line) => !claudeServiceLine(line) && line.includes('"role":"assistant"') };

/** Native root-chat pages. New live entries do not move a saved older cursor. */
export function readTranscriptHistory(input: SessionInfo, cursor?: string): SessionActivity | undefined {
  const session = localTaskTransfers().nativeSession(input);
  if (session.sessionId === input.sessionId && session.sessionId.startsWith('transfer-')
    || cursor?.startsWith('transfer-context:')) return transferHistory(input, cursor);
  if (session.agent === "antigravity" || session.agent === "kimi") {
    const page = session.agent === "kimi" ? kimiHistory(session, cursor) : antigravityHistory(session, cursor);
    return page ? { ...page, sessionId: input.sessionId } : undefined;
  }
  if (session.agent === "cursor") {
    const page = cursorConversationHistory(session, cursor);
    if (!page || cursor) return page;
    const entries = new Map(cursorActivity(session, true).map(entry => [entry.id, entry]));
    for (const entry of page.entries) entries.set(entry.id, entry);
    return { ...page, entries: [...entries.values()].sort((a, b) => a.createdAt - b.createdAt).slice(-80) };
  }
  if (session.agent !== "codex" && session.agent !== "claude") return undefined;
  let path = session.agent === "claude" ? claudeLogPath(session.sessionId)
    : codexLogPathForSession(session.sessionId, session.startedAt);
  if (!path && session.agent === "codex") {
    codexLogLines(session.sessionId);
    path = codexLogPathForSession(session.sessionId, session.startedAt);
  }
  if (!path) return undefined;
  let window;
  const claude = session.agent === "claude";
  try { window = previousNativeLines(path, session.sessionId, cursor, claude ? CLAUDE_PAGE : undefined); }
  catch { return undefined; }
  if (!window) return undefined;
  const pageLines = claude ? window.lines.filter((line) => !claudeServiceLine(line.text)) : window.lines;
  const lines = pageLines.map((line) => line.text);
  const usage = session.agent === "claude" ? claudeCapabilityUsage(session, lines) : codexCapabilityUsage(session, lines);
  const observations = new Map(usage.map((item) => [item.sourceId, item]));
  const out: ActivityEntry[] = [];
  const seen = new Set<string>();
  const changes = recordedFileChanges(lines);
  const recorded = session.agent === "claude" ? claudeRecordedChanges(session, lines) : undefined;
  const details = recordedToolDetails(lines);
  const offsets = new Map<string, number>();
  for (const line of pageLines) {
    const before = out.length;
    if (session.agent === "claude") {
      appendClaudeActivity({ out, seen, session, lines: [line.text], observations, fullText: true, recorded });
    } else {
      appendCodexActivity({ out, seen, session, lines: [line.text], observations, changes, details, fullText: true });
    }
    for (const entry of out.slice(before)) offsets.set(entry.id, line.offset);
  }
  let from = Math.max(0, out.length - 40);
  // Include the question above the first answer, without loading an unbounded turn.
  while (from > Math.max(0, out.length - 80) && out[from]?.kind !== "user") from--;
  let entries = out.slice(from);
  for (const entry of entries) {
    if (entry.kind !== "final") continue;
    const summary = withCodexAgentChanges(session,
      completedTurnChanges(path, session.sessionId, entry.id, offsets.get(entry.id)!, window.lines,
        session.worktree ?? session.cwd), entry.createdAt);
    entry.fileChanges = summary.files;
    entry.fileChangesComplete = summary.complete;
  }
  let bytes = 0;
  const bounded: ActivityEntry[] = [];
  for (const source of entries.reverse()) {
    // A large patch still appears, with an explicit bounded diff preview.
    const entry = boundedEntry(source);
    const size = Buffer.byteLength(JSON.stringify(entry));
    if (bytes + size > 384 * 1024 && bounded.length > 0) break;
    bytes += size;
    bounded.unshift(entry);
  }
  entries = bounded;
  const offset = entries[0] ? offsets.get(entries[0].id)!
    : window.lines[0]?.offset ?? window.start;
  const prior = input.sessionId !== session.sessionId && offset === 0 ? transferHistory(input) : undefined;
  return { type: "session.activity", sessionId: input.sessionId, agent: session.agent,
    state: cursor ? session.state : observeSessionExecution(input)?.session.state ?? session.state,
    entries, generatedAt: Date.now(), history: {
      hasMore: offset > 0 || Boolean(prior?.entries.length),
      ...(offset > 0 ? { cursor: window.cursorAt(offset) }
        : prior?.entries.length ? { cursor: `transfer-context:${prior.entries.length + (prior.history?.hasMore ? Number(prior.history.cursor?.split(':')[1]) : 0)}` } : {}),
      ...(cursor ? { requestedCursor: cursor } : {}),
    } };
}
