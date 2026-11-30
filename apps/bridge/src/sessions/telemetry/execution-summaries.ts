import type { CapabilityExecutionSummary, CapabilityUsageStatus, RemoteCapabilityUsageEvent } from '../../../../../packages/protocol/schema';
import { MAX_CAPABILITY_USAGE_PAYLOAD_BYTES } from './wire-budget';

/** Preserve execution attribution before recent call details are trimmed. */
export function createExecutionSummaries() {
  const rows = new Map<string, CapabilityExecutionSummary>();
  const seen = new Set<string>();
  return {
    add(event: RemoteCapabilityUsageEvent, source: 'native-history' | 'transcript') {
      if (event.kind === 'cli' || !event.sessionId || !event.agent) return;
      const identity = JSON.stringify([event.agent, event.sessionId, event.sourceId]);
      if (seen.has(identity)) return;
      seen.add(identity);
      const key = JSON.stringify([event.agent, event.sessionId, event.kind, event.name]);
      const row = rows.get(key) ?? { sessionId: event.sessionId, agent: event.agent,
        kind: event.kind, name: event.name, count: 0, failures: 0, cancelled: 0,
        lastUsedAt: 0, source };
      row.count++;
      row.failures += event.outcome === 'error' ? 1 : 0;
      row.cancelled += event.outcome === 'cancelled' ? 1 : 0;
      row.lastUsedAt = Math.max(row.lastUsedAt, event.createdAt);
      if (event.durationMs != null) {
        row.durationMs = (row.durationMs ?? 0) + event.durationMs;
        row.durationCount = (row.durationCount ?? 0) + 1;
      }
      addTokens(row, event.inputTokens, event.outputTokens);
      rows.set(key, row);
    },
    merge(summary: CapabilityExecutionSummary) {
      const key = JSON.stringify([summary.agent, summary.sessionId, summary.kind, summary.name]);
      const previous = rows.get(key);
      if (!previous) { rows.set(key, { ...summary }); return; }
      previous.count += summary.count;
      previous.failures += summary.failures;
      previous.cancelled += summary.cancelled;
      previous.lastUsedAt = Math.max(previous.lastUsedAt, summary.lastUsedAt);
      if (summary.durationCount) {
        previous.durationCount = (previous.durationCount ?? 0) + summary.durationCount;
        previous.durationMs = (previous.durationMs ?? 0) + (summary.durationMs ?? 0);
      }
      addTokens(previous, summary.inputTokens, summary.outputTokens);
    },
    rows: () => [...rows.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt).slice(0, 128),
  };
}

/** Estimated tokens in and out, absent while none were counted. */
function addTokens(row: CapabilityExecutionSummary, input: number | undefined, output: number | undefined): void {
  if (input) row.inputTokens = (row.inputTokens ?? 0) + input;
  if (output) row.outputTokens = (row.outputTokens ?? 0) + output;
}

export function budgetExecutionSummaries(rows: CapabilityExecutionSummary[],
  envelope: Omit<CapabilityUsageStatus, 'events' | 'executionSummaries'>): CapabilityExecutionSummary[] {
  const budget = Math.max(0, MAX_CAPABILITY_USAGE_PAYLOAD_BYTES - 8192
    - Buffer.byteLength(JSON.stringify({ ...envelope, events: [], executionSummaries: [] })));
  let bytes = 0;
  return rows.filter(row => {
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes + size > budget) return false;
    bytes += size;
    return true;
  }).slice(0, 128);
}
