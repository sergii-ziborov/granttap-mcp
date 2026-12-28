import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeviceManagementRequest } from '../../../../../packages/protocol/schema';
import { handleDeviceManagement } from '../index';
import { writeHoldState } from '../../runtime-updates/drain/state';

test('only the paired controller on the concrete computer route can manage it; replies stay private', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const directory = mkdtempSync(join(tmpdir(), 'granttap-device-handler-'));
  const before = { ...process.env };
  Object.assign(process.env, { GRANTTAP_CONFIG_DIR: directory, GRANTTAP_COMPUTER_ID: 'qa-mac',
    GRANTTAP_CLAUDE_BIN: process.execPath, GRANTTAP_CODEX_BIN: process.execPath,
    GRANTTAP_GROK_BIN: process.execPath, GRANTTAP_CURSOR_AGENT_BIN: process.execPath, GRANTTAP_GROK_DIR: directory });
  writeFileSync(join(directory, 'machine.json'), JSON.stringify({ room: 'paired-room', role: 'machine', peerPublicKey: 'phone' }));
  const sent: any[] = [];
  let completed!: () => void;
  const done = new Promise<void>(resolve => { completed = resolve; });
  const client = { room: 'paired-room', sendToPeer: async (value: any, peer: string, options: any) => {
    sent.push({ value, peer, options }); if (value.phase === 'completed') completed();
  } } as any;
  const request: DeviceManagementRequest = { type: 'device.manage', requestId: 'private-status', action: 'status', createdAt: Date.now() };
  try {
    assert.equal(await handleDeviceManagement(client, request, undefined), false);
    assert.equal(await handleDeviceManagement(client, request, 'foreign-phone'), false);
    assert.equal(await handleDeviceManagement({ ...client, room: 'other-room' }, request, 'phone'), false);
    assert.equal(await handleDeviceManagement(client, { ...request, computerId: 'other-mac' }, 'phone'), false);
    assert.equal(await handleDeviceManagement(client, { ...request, createdAt: Date.now() - 300_000 }, 'phone'), false);
    assert.equal(sent.length, 0);
    writeHoldState(join(directory, 'runtime-updates'), { version: '9.9.9', phase: 'waiting', nextAttemptAt: Date.UTC(2026, 10, 17, 12),
      attempts: 1, blockers: [{ kind: 'approval', count: 1 }], survivingRuns: 0, updatedAt: Date.now() });
    assert.equal(await handleDeviceManagement(client, request, 'phone'), true);
    await done;
    assert.equal(sent.at(-1).value.snapshot.computerId, 'qa-mac');
    assert.deepEqual({ ...sent.at(-1).value.snapshot.runtimeUpdateHold, updatedAt: 0 }, { version: '9.9.9', phase: 'waiting',
      nextAttemptAt: Date.UTC(2026, 10, 17, 12), attempts: 1, blockers: [{ kind: 'approval', count: 1 }], survivingRuns: 0,
      updatedAt: 0, summary: 'The last wait gave up; the next one starts at 12:00 UTC. Still going: 1 approval waiting on the phone.' },
      'the phone is told why a newer runtime waits');
    assert.equal(sent.at(-1).value.snapshot.runtimeVersion,
      JSON.parse(readFileSync(new URL('../../../../../package.json', import.meta.url), 'utf8')).version);
    assert.equal(sent.every(x => x.peer === 'phone' && x.options.urgent === true && x.options.ttlMs === 60_000), true);
    assert.equal(sent.every(x => x.options.reliable === true), true, 'both status snapshots survive a phone reconnect');
    const count = sent.length;
    assert.equal(await handleDeviceManagement(client, request, 'phone'), true);
    assert.equal(sent.length, count + 1, 'A retry returns the saved result rather than repeating the command');
    assert.equal(await handleDeviceManagement(client, { ...request, action: 'runtime-restart', computerId: 'qa-mac' }, 'phone'), false);
    assert.equal(sent.length, count + 1, 'A reused id cannot execute a different mutation');
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
  }
});

test('a disconnected phone recovers the original provider update result privately without executing it again', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'granttap-update-recovery-'));
  const before = { ...process.env };
  const command = join(directory, 'grok'), counter = join(directory, 'updates');
  writeFileSync(counter, '0');
  writeFileSync(command, `#!${process.execPath}\nconst fs=require('node:fs');const p=${JSON.stringify(counter)};
    if(process.argv[2]==='update')fs.writeFileSync(p,String(Number(fs.readFileSync(p))+1));
    if(process.argv[2]==='--version')console.log('grok 1.0.'+fs.readFileSync(p,'utf8'));\n`);
  chmodSync(command, 0o755);
  Object.assign(process.env, { GRANTTAP_CONFIG_DIR: directory, GRANTTAP_COMPUTER_ID: 'update-mac',
    GRANTTAP_CLAUDE_BIN: process.execPath, GRANTTAP_CODEX_BIN: process.execPath,
    GRANTTAP_GROK_BIN: command, GRANTTAP_CURSOR_AGENT_BIN: process.execPath, GRANTTAP_GROK_DIR: directory });
  writeFileSync(join(directory, 'machine.json'), JSON.stringify({ room: 'update-room', role: 'machine',
    peerPublicKey: 'owner', extraPeerPublicKeys: ['other-controller'] }));
  const sent: any[] = [];
  const client = { room: 'update-room', sendToPeer: async (value: any, peer: string, options: any) => {
    sent.push({ value, peer, options });
  } } as any;
  const request: DeviceManagementRequest = { type: 'device.manage', requestId: 'owned-update', computerId: 'update-mac',
    action: 'provider-update', agent: 'grok', createdAt: Date.now() };
  const wait = async (id: string) => {
    const until = Date.now() + 15_000;
    while (!sent.some(x => x.value.requestId === id && ['completed', 'failed'].includes(x.value.phase))) {
      assert(Date.now() < until, 'operation must finish'); await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  try {
    await handleDeviceManagement(client, request, 'owner'); await wait(request.requestId);
    assert.equal(sent.at(-1).value.phase, 'completed');
    assert.equal(sent.at(-1).value.snapshot.providers.find((p: any) => p.agent === 'grok').version, '1.0.1');
    // A phone before build 395 refuses a snapshot whose providers name a sixth agent: Kimi Code travels apart.
    assert.ok(!sent.at(-1).value.snapshot.providers.some((p: any) => p.agent === 'kimi'));
    assert.deepEqual(sent.at(-1).value.snapshot.moreProviders.map((p: any) => p.agent), ['kimi']);
    await handleDeviceManagement(client, request, 'owner');
    sent.length = 0;
    const status: DeviceManagementRequest = { ...request, requestId: 'recover-status', action: 'status', agent: undefined, operationId: request.requestId };
    await handleDeviceManagement(client, status, 'owner'); await wait(status.requestId);
    assert(sent.some(x => x.value.requestId === request.requestId && x.value.phase === 'completed'));
    assert(sent.every(x => x.options.reliable === (x.value.action === 'status')), 'recovered updates stay ephemeral');
    assert.equal(readFileSync(counter, 'utf8'), '1', 'status and repeated taps cannot rerun an update');
    sent.length = 0;
    await handleDeviceManagement(client, { ...status, requestId: 'other-status' }, 'other-controller'); await wait('other-status');
    assert(!sent.some(x => x.value.requestId === request.requestId), 'another paired controller cannot read the private result');
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before); rmSync(directory, { recursive: true, force: true });
  }
});

test('account-add answers with a snapshot listing the account signed out, and account-remove keeps its folder', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'granttap-account-actions-'));
  const before = { ...process.env };
  const claude = join(directory, 'claude');
  writeFileSync(claude, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({ loggedIn: false, authMethod: 'none' }));\n`);
  chmodSync(claude, 0o755);
  Object.assign(process.env, { GRANTTAP_CONFIG_DIR: directory, HOME: join(directory, 'home'), GRANTTAP_COMPUTER_ID: 'account-mac',
    GRANTTAP_CLAUDE_BIN: claude, GRANTTAP_CODEX_BIN: process.execPath, GRANTTAP_GROK_BIN: process.execPath,
    GRANTTAP_CURSOR_AGENT_BIN: process.execPath, GRANTTAP_GROK_DIR: directory });
  writeFileSync(join(directory, 'machine.json'), JSON.stringify({ room: 'account-room', role: 'machine', peerPublicKey: 'owner' }));
  const sent: any[] = [];
  const client = { room: 'account-room', sendToPeer: async (value: any) => { sent.push(value); } } as any;
  const run = async (fields: Partial<DeviceManagementRequest>) => {
    const request = { type: 'device.manage', requestId: `r-${sent.length}`, computerId: 'account-mac', agent: 'claude',
      createdAt: Date.now(), ...fields } as DeviceManagementRequest;
    await handleDeviceManagement(client, request, 'owner');
    const until = Date.now() + 15_000;
    while (!sent.some(x => x.requestId === request.requestId && ['completed', 'failed'].includes(x.phase))) {
      assert(Date.now() < until, 'operation must finish'); await new Promise(resolve => setTimeout(resolve, 10));
    }
    return [...sent].reverse().find(x => x.requestId === request.requestId);
  };
  try {
    const added = await run({ action: 'account-add', accountLabel: 'Work' });
    assert.equal(added.message, 'Added Claude Code · Work. Sign in to use it.');
    assert.deepEqual(added.snapshot.accounts.map(({ createdAt: _at, ...account }: any) => account),
      [{ id: 'work', agent: 'claude', label: 'Work', authentication: 'signed-out', activeRequests: 0 }]);
    const ghost = await run({ action: 'provider-login', account: 'ghost' });
    assert.deepEqual([ghost.phase, ghost.message], ['failed', 'This Claude Code account is no longer on this computer.']);
    const removed = await run({ action: 'account-remove', account: 'work' });
    assert.equal(removed.phase, 'completed');
    assert.deepEqual(removed.snapshot.accounts, []);
    assert.match(removed.message, /stays on this computer/);
    assert.equal(statSync(join(directory, 'home', '.claude-work')).isDirectory(), true);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before); rmSync(directory, { recursive: true, force: true });
  }
});
