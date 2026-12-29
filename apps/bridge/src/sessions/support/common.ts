/**
 * Shared helpers for reading agent session logs on disk.
 */
import { readdirSync, statSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SessionState } from "../../../../../packages/protocol/schema";

/** A session is "working" if its log moved within this window. */
export const WORKING_MS = 90_000;
/** Beyond this idle age a session moves from the live list into history. */
export const LIVE_MS = 6 * 60 * 60 * 1000;
/** Token summary remains recent, while chat history is retained for six months. */
export const TOKEN_WINDOW_MS = 12 * 60 * 60 * 1000;
export const HISTORY_RETENTION_MS = 180 * 24 * 60 * 60 * 1000;
export const TOKEN_WINDOW_HOURS = TOKEN_WINDOW_MS / (60 * 60 * 1000);
/** Monitor's regular scan stays bounded; History expands its source on demand. */
export const MAX_FILES = 200;
export const MAX_LIVE = 40;
/** Keep every agent visible in Active even when another provider floods. */
export const LIVE_RESERVE_PER_AGENT = 10;
export const MAX_HISTORY = 320;

export type Scan = {
  sessions: import("../../../../../packages/protocol/schema").SessionInfo[];
  tokensRecent: number;
  sourceLimited?: boolean;
  /** Short runs a chat started, kept out of `sessions`: they are shown under that chat. */
  helperRuns?: import("../../helper-runs").HelperRunSession[];
  /** Where each session came from, for naming the chat that started it; never published. */
  lineage?: import("../../started-by").LineageFact[];
  /** Pictures each chat's newest answer saved in its working folder, for the monitor to keep; never published. */
  pictures?: import("../../helper-runs/pictures/chats").ChatPictureHint[];
};

/**
 * Log-age states only. "waiting" means blocked on the user (approval / ask) and
 * must be set by the gate/MCP path — never inferred from "was active recently"
 * (that made every live chat show Waiting on the phone).
 */
export function stateFor(lastActivityAt: number): SessionState {
  const age = Date.now() - lastActivityAt;
  if (age <= WORKING_MS) return "working";
  return "idle";
}

export function safeParse(line: string): any | null {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

export function ts(value: unknown): number {
  if (typeof value === "number") {
    // Agent logs sometimes use unix seconds. Values below 1e11 (~1973 in ms)
    // cannot be millisecond timestamps for real chat history.
    if (value > 0 && value < 1e11) return value * 1000;
    return value;
  }
  if (typeof value === "string") {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && asNum > 0) {
      if (asNum < 1e11) return asNum * 1000;
      return asNum;
    }
    const t = Date.parse(value);
    if (!Number.isNaN(t)) return t;
  }
  return 0;
}

/** Every recent *.jsonl under a root, newest first. */
export function recentLogs(root: string, depth = 4, limit = MAX_FILES): string[] {
  return recentLogsAcross([root], depth, limit);
}

/** Every recent *.jsonl under any of these roots, newest first: Claude Code's default folder and its accounts'. */
export function recentLogsAcross(roots: readonly string[], depth = 4, limit = MAX_FILES): string[] {
  const out: { path: string; mtime: number }[] = [];
  const walk = (dir: string, level: number): void => {
    if (level > depth) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { walk(full, level + 1); continue; }
      const log = entry.name.endsWith(".jsonl");
      // Only a log's age matters; a link may stand for a folder.
      if (!log && !entry.isSymbolicLink()) continue;
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full, level + 1);
      else if (log && Date.now() - st.mtimeMs <= HISTORY_RETENTION_MS) {
        out.push({ path: full, mtime: st.mtimeMs });
      }
    }
  };
  for (const root of roots) walk(root, 0);
  return out.sort((a, b) => b.mtime - a.mtime).slice(0, limit).map((f) => f.path);
}

export function claudeProjectsRoot(): string {
  return (
    process.env.GRANTTAP_CLAUDE_PROJECTS_DIR ??
    process.env.NODVOX_CLAUDE_PROJECTS_DIR ??
    join(homedir(), ".claude", "projects")
  );
}

export function codexSessionsRoot(): string {
  return (
    process.env.GRANTTAP_CODEX_SESSIONS_DIR ??
    process.env.NODVOX_CODEX_SESSIONS_DIR ??
    join(homedir(), ".codex", "sessions")
  );
}

export function cursorTranscriptsRoot(): string {
  return (
    process.env.GRANTTAP_CURSOR_TRANSCRIPTS_DIR ??
    join(homedir(), ".cursor", "projects")
  );
}

export function grokSessionsRoot(): string {
  return process.env.GRANTTAP_GROK_SESSIONS_DIR
    ?? join(process.env.GROK_HOME ?? join(homedir(), ".grok"), "sessions");
}
