import { statSync } from 'node:fs';
import type { SessionInfo } from '../../../../../packages/protocol/schema';
import { nativeTranscriptSource, restoreNativeTranscriptSource } from '../../sessions/native-source';
import { CODEX_ACTIVITY_TAIL_BYTES, readCodexLogWindow } from '../../sessions/scan/codex';
import { safeParse } from '../../sessions/support/common';
import { transferPromptIntro } from '../prompt';
import type { PreparedTransfer } from '../records';

const START_EVENTS = new Set(['task_started', 'turn_started']);
const END_EVENTS = new Set(['task_complete', 'turn_complete', 'turn_aborted']);

function matchesPrompt(text: unknown, intro: string): boolean {
  if (typeof text !== 'string' || !text.includes('\n<current-user-request>\n')) return false;
  return text.startsWith(intro) || (text.startsWith('GrantTap Project guidance (advisory, applies to this Project):')
    && text.includes(`\n\nCurrent request:\n${intro}`));
}

function matchesUserRow(row: any, turnId: string, intro: string): boolean {
  const payload = row?.payload;
  if (!payload) return false;
  if (row.type === 'response_item' && payload.type === 'message' && payload.role === 'user') {
    return Array.isArray(payload.content) && payload.content.some((block: any) =>
      block?.type === 'input_text' && matchesPrompt(block.text, intro));
  }
  if (row.type !== 'event_msg' || (payload.turn_id != null && payload.turn_id !== turnId)) return false;
  if (payload.type === 'user_message') return matchesPrompt(payload.message ?? payload.text, intro);
  const item = payload.item;
  return payload.type === 'item_completed' && item?.type === 'UserMessage'
    && Array.isArray(item.content) && item.content.some((block: any) =>
      block?.type === 'text' && matchesPrompt(block.text, intro));
}

function completedFirstTurn(path: string, candidate: SessionInfo, workspace: string, intro: string): boolean {
  let lines: string[];
  try {
    // The first request may follow multi-megabyte attachment/context rows. Keep reads bounded.
    lines = readCodexLogWindow(path, CODEX_ACTIVITY_TAIL_BYTES);
  } catch { return false; }
  const meta = safeParse(lines[0] ?? '');
  if (meta?.type !== 'session_meta' || meta.payload?.id !== candidate.sessionId || meta.payload.cwd !== workspace
    || !(meta.payload.source === 'exec' || meta.payload.originator === 'codex_exec')) return false;

  let turnId: string | undefined;
  let matches = false;
  for (const line of lines.slice(1)) {
    const row = safeParse(line);
    const event = row?.type === 'event_msg' ? row.payload : undefined;
    if (event && START_EVENTS.has(event.type)) {
      if (turnId || typeof event.turn_id !== 'string' || !event.turn_id) return false;
      turnId = event.turn_id;
    }
    if (!turnId) continue;
    if (event && END_EVENTS.has(event.type)) return matches && event.turn_id === turnId;
    matches ||= matchesUserRow(row, turnId, intro);
  }
  return false;
}

const checkedRollouts = new Map<string, { revision: string; matches: boolean }>();

function matchesRollout(candidate: SessionInfo, row: PreparedTransfer, intro: string): boolean {
  const path = nativeTranscriptSource(candidate);
  if (!path) return false;
  try {
    const stat = statSync(path);
    const revision = `${path}:${stat.ino}:${stat.mtimeMs}:${stat.size}`;
    const key = `${row.sessionId}:${candidate.sessionId}`;
    const cached = checkedRollouts.get(key);
    if (cached?.revision === revision) return cached.matches;
    const matches = restoreNativeTranscriptSource(candidate, path) && completedFirstTurn(path, candidate, row.workspace, intro);
    checkedRollouts.delete(key);
    checkedRollouts.set(key, { revision, matches });
    while (checkedRollouts.size > 256) checkedRollouts.delete(checkedRollouts.keys().next().value!);
    return matches;
  } catch { return false; }
}

/** Only a completed first turn bearing this exact preparation can repair an unbound transfer. */
export function recoverCodexTransfer(row: PreparedTransfer, contextPath: string, native: SessionInfo[],
  linkedNativeIds: ReadonlySet<string>): string | undefined {
  const intro = transferPromptIntro(row, contextPath);
  let result: string | undefined;
  for (const candidate of native) {
    if (candidate.agent !== 'codex' || candidate.state !== 'idle' || candidate.cwd !== row.workspace
      || candidate.startedAt < row.acceptedAt || linkedNativeIds.has(candidate.sessionId)) continue;
    if (!matchesRollout(candidate, row, intro)) continue;
    if (result) return undefined;
    result = candidate.sessionId;
  }
  return result;
}
