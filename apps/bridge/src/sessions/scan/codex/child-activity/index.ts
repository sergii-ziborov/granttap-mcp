import { statSync } from "node:fs";
import type { ActivityEntry, SessionInfo } from "../../../../../../../packages/protocol/schema";
import { MAX_ACTIVITY_ENTRIES } from "../../../support/activity-helpers";
import { childEntryFields } from "../../../support/child-threads";
import { appendCodexSource, codexCapabilityUsage } from "../activity";
import { codexActivitySourcesBySession, codexSummaryCache, type CodexActivitySource } from "../shared";

/** One more than a chat shows, so a longer agent log is still recognised as longer. */
const KEPT_ENTRIES = MAX_ACTIVITY_ENTRIES + 1;
const KEPT_SOURCES = 512;
const newestBySource = new Map<string, { revision: string; entries: ActivityEntry[] }>();

/** Moves when the agent's log, its name on the phone, or what the chat list knows of its calls changes. */
function sourceRevision(source: CodexActivitySource): string | undefined {
  try {
    const { dev, ino, size, mtimeMs } = statSync(source.path);
    return JSON.stringify([dev, ino, size, mtimeMs, codexSummaryCache.get(source.path)?.mtimeMs,
      source.child && childEntryFields(source.child)]);
  } catch { return undefined; }
}

/** The rows a chat can show of one agent: its newest, and its newest MCP and Skill calls. */
function newestEntries(entries: ActivityEntry[]): ActivityEntry[] {
  const sorted = entries.sort((a, b) => a.createdAt - b.createdAt);
  const kept = new Set([...sorted.slice(-KEPT_ENTRIES),
    ...sorted.filter(entry => entry.mcpServer || entry.skill).slice(-KEPT_ENTRIES)]);
  return sorted.filter(entry => kept.has(entry));
}

/**
 * What a chat's forked agents did last. The chat's own log is not opened, and an agent's log is read again
 * only after it changed: a chat with dozens of finished agents is asked for every few seconds while it is
 * open on a phone, and reading them all stopped the whole monitor for five seconds each time.
 */
export function codexChildActivity(session: SessionInfo): ActivityEntry[] {
  let observations: Parameters<typeof appendCodexSource>[0]["observations"] | undefined;
  const all: ActivityEntry[] = [];
  for (const source of codexActivitySourcesBySession.get(session.sessionId) ?? []) {
    if (!source.child) continue;
    const revision = sourceRevision(source);
    if (!revision) continue;
    const key = `${session.sessionId}\0${source.path}`;
    let known = newestBySource.get(key);
    if (known?.revision !== revision) {
      observations ??= new Map(codexCapabilityUsage(session).map(item => [item.sourceId, item]));
      const out: ActivityEntry[] = [];
      appendCodexSource({ out, seen: new Set(), session, source, observations });
      known = { revision, entries: newestEntries(out) };
    }
    newestBySource.delete(key);
    newestBySource.set(key, known);
    all.push(...known.entries);
  }
  while (newestBySource.size > KEPT_SOURCES) newestBySource.delete(newestBySource.keys().next().value!);
  return all.sort((a, b) => a.createdAt - b.createdAt);
}
