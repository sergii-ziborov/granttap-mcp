import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { RelayClient } from '../../../../../../packages/core/relay-client';
import type { DeviceManagementRequest, DeviceManagementResult } from '../../../../../../packages/protocol/schema';
import { handleDeviceManagement } from '../../index';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'granttap-status-retry-'));
  const previous = process.env;
  process.env = { ...previous, HOME: home, GRANTTAP_CONFIG_DIR: home, GRANTTAP_COMPUTER_ID: 'fixture-computer',
    GRANTTAP_CLAUDE_BIN: process.execPath, GRANTTAP_CODEX_BIN: process.execPath,
    GRANTTAP_GROK_BIN: process.execPath, GRANTTAP_CURSOR_AGENT_BIN: process.execPath };
  writeFileSync(join(home, 'machine.json'), JSON.stringify({ room: 'test-room', role: 'machine', peerPublicKey: 'fixture' }));
  t.after(() => { process.env = previous; rmSync(home, { recursive: true, force: true }); });
  t.mock.method(globalThis, 'fetch', async () => { throw Error('offline'); });
}

test('a status lost before its first write can be answered after reconnect instead of acknowledging the loss', async t => {
  fixture(t);
  const request: DeviceManagementRequest = {
    type: 'device.manage', requestId: 'disconnected', action: 'status', createdAt: Date.now(),
  };
  const replies: DeviceManagementResult[] = [];
  let online = false;
  let complete!: () => void;
  const done = new Promise<void>(resolve => { complete = resolve; });
  const client = { room: 'test-room', sendToPeer: async (value: DeviceManagementResult) => {
    if (!online) throw Error('socket closed');
    replies.push(value);
    if (value.phase === 'completed') complete();
  } } as unknown as RelayClient;
  assert.equal(await handleDeviceManagement(client, request, 'fixture'), false);
  online = true;
  assert.equal(await handleDeviceManagement(client, request, 'fixture'), true);
  await done;
  assert.deepEqual(replies.map(value => value.phase), ['running', 'completed']);
  assert.ok(replies.every(value => value.snapshot?.runtimeVersion && value.requestId === request.requestId));
});

test('a provider sign-in response never gets stored by the relay', async t => {
  fixture(t);
  const request: DeviceManagementRequest = {
    type: 'device.manage', requestId: 'login', action: 'provider-login', agent: 'claude', account: 'missing',
    createdAt: Date.now(), computerId: 'fixture-computer',
  };
  const storage: boolean[] = [];
  const client = { room: 'test-room', sendToPeer: async (_: unknown, peer: string, options: { reliable: boolean }) => {
    assert.equal(peer, 'fixture');
    storage.push(options.reliable);
  } } as unknown as RelayClient;
  assert.equal(await handleDeviceManagement(client, request, 'fixture'), true);
  assert.deepEqual(storage, [false]);
});

test('a dropped final snapshot is available on retry without replacing it with a socket error', async t => {
  fixture(t);
  const request: DeviceManagementRequest = {
    type: 'device.manage', requestId: 'final-lost', action: 'status', createdAt: Date.now(),
  };
  const replies: DeviceManagementResult[] = [];
  let drop!: () => void;
  const dropped = new Promise<void>(resolve => { drop = resolve; });
  const client = { room: 'test-room', sendToPeer: async (value: DeviceManagementResult) => {
    replies.push(value);
    if (value.phase === 'completed' && replies.length === 2) {
      drop();
      throw Error('socket closed');
    }
  } } as unknown as RelayClient;
  assert.equal(await handleDeviceManagement(client, request, 'fixture'), true);
  await dropped;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(await handleDeviceManagement(client, request, 'fixture'), true);
  assert.deepEqual(replies.map(value => value.phase), ['running', 'completed', 'completed']);
  assert.deepEqual(replies[2], replies[1]);
});
