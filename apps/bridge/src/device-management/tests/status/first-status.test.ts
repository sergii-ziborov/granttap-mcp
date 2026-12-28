import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { RelayClient } from '../../../../../../packages/core/relay-client';
import { DeviceManagementResult, type DeviceManagementRequest } from '../../../../../../packages/protocol/schema';
import { handleDeviceManagement } from '../../index';

test('the phone learns the running MCP version before optional checks finish, and retries keep that answer', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-first-status-'));
  const previous = process.env;
  const tool = join(root, 'agent');
  writeFileSync(tool, `#!${process.execPath}\nconsole.log(JSON.stringify({loggedIn:true}))\n`);
  chmodSync(tool, 0o755);
  process.env = { ...previous, HOME: root, GRANTTAP_CONFIG_DIR: root, GRANTTAP_COMPUTER_ID: 'test-mac',
    GRANTTAP_CLAUDE_BIN: tool, GRANTTAP_CODEX_BIN: tool, GRANTTAP_CURSOR_AGENT_BIN: tool,
    GRANTTAP_GROK_BIN: tool, GRANTTAP_GROK_DIR: root };
  writeFileSync(join(root, 'machine.json'), JSON.stringify({ room: 'test-room', role: 'machine', peerPublicKey: 'owner' }));
  t.after(() => { process.env = previous; rmSync(root, { recursive: true, force: true }); });

  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const checking = new Promise<void>(resolve => { started = resolve; });
  t.mock.method(globalThis, 'fetch', async () => {
    started();
    await blocked;
    throw new Error('Registry unavailable');
  });
  const answers: DeviceManagementResult[] = [];
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const client = { room: 'test-room', sendToPeer: async (answer: DeviceManagementResult, peer: string) => {
    assert.equal(peer, 'owner');
    answers.push(DeviceManagementResult.parse(answer));
    if (answer.phase === 'completed' || answer.phase === 'failed') finish();
  } } as unknown as RelayClient;
  const request: DeviceManagementRequest = {
    type: 'device.manage', action: 'status', createdAt: Date.now(), requestId: 'refresh',
  };
  await handleDeviceManagement(client, request, 'owner');
  await checking;
  try {
    assert.equal(answers.length, 1);
    const first = answers[0]!;
    assert.equal(first.phase, 'running');
    assert.ok(first.snapshot, 'the first frame must identify the MCP while the registry is still unavailable');
    assert.equal(first.snapshot.computerId, 'test-mac');
    assert.equal(first.snapshot.cacheMeasured, false);
    assert.equal(first.snapshot.providers.find(p => p.agent === 'claude')?.authentication, 'unknown');
    assert.equal(first.snapshot.phones, undefined);
    const retry = handleDeviceManagement(client, request, 'owner');
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(answers[1], first, 'a repeated read must not wait behind the blocked registry');
    await retry;
  } finally {
    release();
    await done;
  }
  const last = answers.at(-1)!;
  assert.equal(last.phase, 'completed');
  assert.equal(last.snapshot?.runtimeEpoch, answers[0]?.snapshot?.runtimeEpoch);
  assert.equal(last.snapshot?.runtimeVersion, answers[0]?.snapshot?.runtimeVersion);
  assert.equal(last.snapshot?.providers.find(p => p.agent === 'claude')?.authentication, 'signed-in');
  assert.ok(last.snapshot!.observedAt > answers[0]!.snapshot!.observedAt);
});
