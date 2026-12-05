import type { SessionInfo } from '../../../../../packages/protocol/schema';
import { safeParse } from '../../sessions/support/common';
import type { RecordedFileChange } from '../changes';
import { claudeAgentChanges, listedChanges, MAX_LISTED_FILES, mergeChange, type ListedChanges } from './claude-agents';
import { createClaudeCallReader } from './claude-calls';
import { codexAgentChanges } from './codex-agents';
import { withFolder } from './folders';
export { changeFolder } from './folders';
export type { ListedChanges } from './claude-agents';
export { committedChanges, MAX_RECORDED_COMMITS, recordedCommit, type RecordedCommit } from './committed-edits';

/**
 * The recorded edits of a Claude page, keyed by the tool call they belong to:
 * each successful Edit, Write or MultiEdit, and for each agent launch every
 * file that agent (or an agent it started) changed.
 */
export function claudeRecordedChanges(session: SessionInfo, lines: readonly string[]): Map<string, ListedChanges> {
  const out = new Map<string, ListedChanges>();
  const launches = new Map<string, string | undefined>(), links = new Map<string, string>();
  const read = createClaudeCallReader({
    edit: (call, change) => out.set(call, { files: [change], complete: true }),
    launch: (call, description) => launches.set(call, description),
    agent: (call, agentId) => links.set(call, agentId),
  });
  for (const line of lines) if (line.includes('"tool_')) read(safeParse(line));
  for (const [call, changes] of claudeAgentChanges(session, launches, links)) out.set(call, changes);
  return out;
}

/** A completed Codex reply's own edits and its agents' edits during the turn, one row per file. */
export function withCodexAgentChanges(session: SessionInfo, reply: { files: RecordedFileChange[]; complete: boolean;
  startedAt?: number }, endedAt: number): ListedChanges {
  const byPath = new Map<string, RecordedFileChange>();
  for (const file of [...reply.files, ...codexAgentChanges(session, reply.startedAt ?? 0, endedAt)]) {
    const previous = byPath.get(file.path);
    byPath.set(file.path, previous ? mergeChange(previous, withFolder(file)) : withFolder(file));
  }
  const files = [...byPath.values()];
  if (files.length <= MAX_LISTED_FILES) return listedChanges(files, reply.complete);
  return { files: spreadAcrossCheckouts(files), complete: false };
}

/** With a partial reply, include each checkout before filling its remaining slots. */
function spreadAcrossCheckouts(files: RecordedFileChange[]): RecordedFileChange[] {
  const byFolder = new Map<string | undefined, RecordedFileChange[]>();
  for (const file of files.sort((a, b) => a.path.localeCompare(b.path))) {
    const group = byFolder.get(file.folder) ?? [];
    group.push(file);
    byFolder.set(file.folder, group);
  }
  const sample: RecordedFileChange[] = [];
  for (let rank = 0; sample.length < MAX_LISTED_FILES; rank++) {
    for (const group of byFolder.values()) {
      const file = group[rank];
      if (file) sample.push(file);
      if (sample.length === MAX_LISTED_FILES) break;
    }
  }
  return sample;
}
