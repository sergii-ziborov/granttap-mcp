import { statSync } from 'node:fs';
import type { ActivityEntry } from '../../../../../../../packages/protocol/schema';

type Kept = { revision: string; threadId: string; fields: string; entries: ActivityEntry[] };
const MAX_KEPT_FILES = 512;
/** A tool call's telemetry comes from the catalog's own pass, which may be this far behind the file. */
const QUIET_MS = 2 * 60_000;
const kept = new Map<string, Kept>();

function quietRevision(path: string, now: number): string | undefined {
  try {
    const stat = statSync(path);
    return now - stat.mtimeMs < QUIET_MS ? undefined : `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch { return undefined; }
}

/**
 * The rows of a subagent that stopped writing, read once. A chat with seventy subagents held a
 * gigabyte of finished transcripts, and every refresh of the open chat read them all again.
 * `fields` gives how the chat names the subagent now; another name reads the file anew.
 */
export function keptChildEntries(path: string, fields: (threadId: string) => string,
  read: () => { threadId: string; entries: ActivityEntry[] } | undefined, now = Date.now()): ActivityEntry[] {
  const revision = quietRevision(path, now);
  const known = kept.get(path);
  if (known && known.revision === revision && known.fields === fields(known.threadId)) {
    kept.delete(path); kept.set(path, known);
    return known.entries;
  }
  kept.delete(path);
  const result = read();
  if (!result) return [];
  if (revision) kept.set(path, { revision, threadId: result.threadId, fields: fields(result.threadId), entries: result.entries });
  while (kept.size > MAX_KEPT_FILES) kept.delete(kept.keys().next().value!);
  return result.entries;
}
