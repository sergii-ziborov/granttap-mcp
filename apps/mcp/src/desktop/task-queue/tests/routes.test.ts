import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { generateKeyPair } from '../../../../../../packages/core/crypto';
import { saveAccountLink } from '../../../../../bridge/src/account-recovery/link';
import { machineConfigPath, saveConfig } from '../../../../../bridge/src/config';
import { writeNetworkSettings } from '../../../../../bridge/src/device-network/settings';
import { firstMessageId, queueFirstMessage } from '../../../../../bridge/src/task-transfer/first-message';
import type { PreparedTransfer } from '../../../../../bridge/src/task-transfer/records';
import { desktopTaskQueue } from '../index';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'granttap-queue-route-'));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(() => {
    if (previous === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const storePath = join(root, 'mesh.json');
  writeFileSync(storePath, JSON.stringify({ version: 1,
    projects: [{ projectId: 'mesh', name: 'Fixture', createdAt: 1 }],
    tasks: [{ taskId: 'task', projectId: 'mesh', title: 'Fixture', goal: 'Fixture',
      state: 'working', createdAt: 1, updatedAt: 2 }],
    executions: [{ taskId: 'task', sessionId: 'chat', provider: 'grok', computerId: 'local', workspace: root, startedAt: 1 }],
  }));
  const keys = generateKeyPair();
  saveConfig(machineConfigPath(), { role: 'machine', myPublicKey: keys.publicKey, mySecretKey: keys.secretKey,
    peerPublicKey: generateKeyPair().publicKey, room: 'ab'.repeat(16), pushAuth: 'cd'.repeat(32),
    relayUrl: 'wss://relay.granttap.com', senderId: 'fixture', deviceName: 'fixture' });
  saveAccountLink({ accountId: randomUUID(), machineId: randomUUID(), machineToken: 'A'.repeat(43) });
  const calls: string[] = [];
  const now = Date.now();
  t.mock.method(globalThis, 'fetch', async (input: URL, init: RequestInit) => {
    const url = new URL(String(input));
    const signed = new Headers(init.headers).has('X-GrantTap-Admission');
    calls.push([init.method, url.origin, signed].join(' '));
    if (url.pathname.endsWith('/admission')) return Response.json({ ticket: 'synthetic', expiresAt: now + 300_000 });
    return Response.json({ job: { id: url.pathname.split('/').at(-1), state: init.method === 'DELETE' ? 'cancelled' : 'queued',
      notBefore: now, expiresAt: now + 60_000 } });
  });
  const delivery_id = randomUUID();
  async function desktop(action: string) {
    const result = await desktopTaskQueue({ action, project_id: 'mesh', task_id: 'task', session_id: 'chat', delivery_id,
      text: 'Fixture', not_before: now, created_at: now }, { storePath, endpointId: 'local', providerEnabled: () => true });
    return (result as { accepted: boolean }).accepted;
  }
  const transfer = () => queueFirstMessage({ projectId: 'mesh', sessionId: 'chat', workspace: root,
    acceptedAt: now, capsule: { taskId: 'task', targetProvider: 'grok' } } as PreparedTransfer,
    { text: 'Fixture' }, firstMessageId('move', 'synthetic'));
  return { calls, desktop, transfer };
}

for (const [mode, endpoint, expected] of [
  ['directLocal', '', 'http://127.0.0.1:3202'],
  ['direct', 'wss://direct.example/ws', 'https://direct.example'],
  ['selfHosted', 'wss://own.example', 'https://own.example'],
] as const) {
  test('desktop requests and the first message after a move follow ' + mode, async t => {
    const f = fixture(t);
    writeNetworkSettings({ mode, port: 3201, endpoint });
    for (const action of ['put', 'status', 'cancel']) assert.equal(await f.desktop(action), true);
    await f.transfer();
    assert.deepEqual(f.calls, ['PUT', 'GET', 'DELETE', 'PUT'].map(method => [method, expected, false].join(' ')));
  });
}

test('the GrantTap server is asked to carry neither a desktop request nor a first message', async t => {
  const f = fixture(t);
  writeNetworkSettings({ mode: 'managed', port: 3201, endpoint: '' });
  for (const action of ['put', 'status', 'cancel']) assert.equal(await f.desktop(action), false);
  await f.transfer(); // Kept on this computer until it has a route.
  assert.deepEqual(f.calls, []);
});

test('a route switch cannot redirect a confirmed desktop operation to a different relay', async t => {
  const f = fixture(t);
  writeNetworkSettings({ mode: 'direct', port: 3201, endpoint: 'wss://direct.example/ws' });
  assert.equal(await f.desktop('put'), true);
  f.calls.length = 0;
  writeNetworkSettings({ mode: 'directLocal', port: 3201, endpoint: '' });
  for (const action of ['put', 'status', 'cancel']) assert.equal(await f.desktop(action), false);
  assert.deepEqual(f.calls, []);
  writeNetworkSettings({ mode: 'direct', port: 3201, endpoint: 'wss://direct.example/ws' });
  assert.equal(await f.desktop('status'), true);
});
