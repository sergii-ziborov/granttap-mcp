import { closeSync, fstatSync, openSync } from 'node:fs';
import { safeParse } from '../../../support/common';
import type { CapabilityObservation } from '../../../telemetry';
import { recordedClaudeUsageIsCurrent } from '../recorded-usage';
import { readTranscriptRows } from '../transcript-reading';

type Collector = { add(row: any): void; snapshot(): CapabilityObservation[] };
type Read = { version: string; collector: Collector; observations: CapabilityObservation[] };

/** Chats beyond the listed ones: a week of them on a busy computer. */
const MAX_CHATS = 64;
const reads = new Map<string, Read>();

/**
 * The tools of a chat the catalog reader holds nothing about, from its transcript a megabyte at a time. Such a
 * transcript used to be taken whole as one string: 600 MB of it left the monitor at two gigabytes. A file that has
 * not changed is not read again; totals that lost an hour to the clock are counted again from what was kept.
 */
export function unlistedClaudeUsage(path: string, collect: () => Collector): CapabilityObservation[] | undefined {
  let fd: number;
  try { fd = openSync(path, 'r'); } catch { reads.delete(path); return undefined; }
  try {
    const { ino, size, mtimeMs } = fstatSync(fd), version = `${ino}:${size}:${mtimeMs}`, known = reads.get(path);
    if (known?.version === version) {
      if (!recordedClaudeUsageIsCurrent(known.observations)) known.observations = known.collector.snapshot();
      return known.observations;
    }
    const collector = collect();
    for (const _ of readTranscriptRows(fd, { offset: 0, tail: Buffer.alloc(0) }, size, line => {
      const row = line ? safeParse(line) : null;
      if (!row) return false;
      collector.add(row);
      return true;
    })) { /* This reader cannot wait: its caller answers at once. */ }
    const observations = collector.snapshot();
    reads.delete(path);
    if (reads.size >= MAX_CHATS) reads.delete(reads.keys().next().value!);
    reads.set(path, { version, collector, observations });
    return observations;
  } catch { return undefined; }
  finally { closeSync(fd); }
}
