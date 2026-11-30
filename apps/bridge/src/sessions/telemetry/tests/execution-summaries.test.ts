import assert from 'node:assert/strict';
import test from 'node:test';
import { CapabilityUsageStatus, type SessionInfo, type RemoteCapabilityUsageEvent } from '../../../../../../packages/protocol/schema';
import { scanCapabilityUsage, scopeCapabilityUsageToRoom } from '../../index';

test('execution evidence survives detail trimming within the complete encrypted payload budget', () => {
  const now = Date.now() - 5000;
  const events: RemoteCapabilityUsageEvent[] = Array.from({ length: 1000 }, (_, index) => ({
    agent: 'codex', sessionId: 'native-task', sourceId: `native-task:call-${index}`,
    name: `${index}-${'long-server-'.repeat(12)}`.slice(0, 160), kind: 'mcp', toolName: 'mcp__server__tool',
    createdAt: now + index, durationMs: 20, outcome: 'success',
  }));
  const status = scanCapabilityUsage([{ agent: 'codex', sessionId: 'native-task' }] as SessionInfo[],
    { scopes: ['native-task'], events, summaries: [] });
  const wire = scopeCapabilityUsageToRoom(status, 'authenticated-room');
  assert.ok(wire.executionSummaries!.length > wire.events.length);
  assert.ok(wire.executionSummaries!.length <= 128);
  assert.ok(Buffer.byteLength(JSON.stringify(wire)) <= 48 * 1024);
  assert.equal(wire.totals?.find(row => row.kind === 'mcp' && row.name == null && row.windowHours === 24)?.count, 1000);
  assert.equal(CapabilityUsageStatus.safeParse(wire).success, true);
});

test('tokens a tool was sent and gave back are summed per tool, per chat and per period', async () => {
  const { observeCapability } = await import('../index');
  const { createCapabilityTotals } = await import('../../support/capability-totals');
  const now = Date.now() - 5000;
  const call = observeCapability({ sourceId: 'call-1', sessionId: 'chat', toolName: 'mcp__gethostwatch__search',
    input: { query: 'x'.repeat(400) }, createdAt: now }, 'y'.repeat(4000), now + 10);
  assert.ok(call);
  assert.ok(call.inputTokens! >= 100 && call.inputTokens! < 120, `arguments ≈ 100 tokens, got ${call.inputTokens}`);
  assert.equal(call.outputTokens, 1000, 'a 4,000-character result is about 1,000 tokens');
  assert.equal(call.estimatedContextTokens, call.inputTokens! + call.outputTokens!);

  const events: RemoteCapabilityUsageEvent[] = [1, 2, 3].map(index => ({
    agent: 'codex', sessionId: 'native-task', sourceId: `native-task:call-${index}`, name: 'gethostwatch', kind: 'mcp',
    toolName: 'mcp__gethostwatch__search', createdAt: now + index, outcome: 'success', inputTokens: 10 * index,
    outputTokens: 100 * index,
  }));
  const status = scanCapabilityUsage([{ agent: 'codex', sessionId: 'native-task' }] as SessionInfo[],
    { scopes: ['native-task'], events, summaries: [] });
  const named = status.totals?.find(row => row.name === 'gethostwatch' && row.windowHours === 24);
  assert.deepEqual([named?.inputTokens, named?.outputTokens], [60, 600]);
  const kind = status.totals?.find(row => row.kind === 'mcp' && row.name == null && row.windowHours === 24);
  assert.deepEqual([kind?.inputTokens, kind?.outputTokens], [60, 600]);
  const summary = status.executionSummaries?.find(row => row.name === 'gethostwatch');
  assert.deepEqual([summary?.inputTokens, summary?.outputTokens], [60, 600]);
  assert.equal(CapabilityUsageStatus.safeParse(status).success, true);

  const totals = createCapabilityTotals(now + 1000);
  totals.merge({ windowHours: 24, kind: 'mcp', name: 'gethostwatch', count: 2, failures: 0, cancelled: 0,
    lastUsedAt: now, inputTokens: 5, outputTokens: 50 });
  totals.add(events[0]!);
  totals.merge({ windowHours: 24, kind: 'mcp', name: 'quiet', count: 1, failures: 0, cancelled: 0, lastUsedAt: now });
  const rows = totals.rows().filter(row => row.windowHours === 24);
  const merged = rows.find(row => row.name === 'gethostwatch');
  assert.deepEqual([merged?.count, merged?.inputTokens, merged?.outputTokens], [3, 15, 150]);
  assert.equal('inputTokens' in rows.find(row => row.name === 'quiet')!, false, 'no tokens counted, none reported');
});
