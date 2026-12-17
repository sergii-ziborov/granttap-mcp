import assert from 'node:assert/strict';
import test from 'node:test';
import { createSync, MATERIAL_PATIENCE_MS } from '..';
import { SourceError, type MaterialRead, type RecordingSource } from '../../source/types';
import { emptyState, VaultError, type Vault } from '../../store';
import { OWNER, segment } from '../../extraction/tests/fixtures';
import { settings } from '../../store/tests/fixture';

const MIN = 60_000;
type World = { files: Array<{ id: string; createdAt: number | null }>; materials: Map<string, MaterialRead>;
  calls: string[]; failNext: SourceError[]; pageSize: number };

function fakeSource(world: World): RecordingSource {
  return {
    async list(cursor) {
      world.calls.push(`list:${cursor ?? 'start'}`);
      const failure = world.failNext.shift();
      if (failure) throw failure;
      const from = cursor === null ? 0 : Number(cursor);
      const items = world.files.slice(from, from + world.pageSize);
      return { items, next: from + world.pageSize < world.files.length ? String(from + world.pageSize) : null };
    },
    async material(id) {
      world.calls.push(`material:${id}`);
      return world.materials.get(id) ?? { status: 'pending' };
    },
  };
}

function memoryVault(): Vault {
  let state = emptyState();
  return { read: () => structuredClone(state), update(change) {
    const copy = structuredClone(state), result = change(copy);
    if (result.changed) state = copy;
    return result.value;
  } };
}

function harness(files: World['files'] = []) {
  const world: World = { files, materials: new Map(), calls: [], failNext: [], pageSize: 2 };
  const vault = memoryVault();
  vault.update(state => { state.source = { id: 'src', ownerAccount: 'acct', externalAccountHash: null, importer: 'mac',
    epoch: 'e1', enabled: true, baseline: null, cursor: null, lastSuccessAt: null, health: { status: 'ok', failures: 0 } };
  return { changed: true, value: 0 }; });
  let now = 1_765_000_000_000;
  const sync = createSync({ source: fakeSource(world), vault, settings: () => settings, clock: () => now, random: () => 0.5 });
  return { world, vault, sync, advance: (ms: number) => { now += ms; }, at: () => now };
}

const ready = (text: string): MaterialRead => ({ status: 'ready', material: { note: null, transcriptComplete: true,
  transcript: [segment(text, OWNER, 30)] } });

test('the first connection only records what already exists; old recordings never become tasks', async () => {
  const { world, vault, sync } = harness([{ id: 'old-3', createdAt: 3 }, { id: 'old-2', createdAt: 2 }, { id: 'old-1', createdAt: 1 }]);
  await sync.pass();
  assert.deepEqual(world.calls, ['list:start', 'list:2']);
  assert.deepEqual(vault.read().source!.baseline!.ids, ['old-3', 'old-2', 'old-1']);
  assert.equal(vault.read().drafts.length, 0);
});

test('a new recording is found, waits for its material without asking again for it, then becomes cards once', async () => {
  const { world, vault, sync, advance, at } = harness([{ id: 'old-1', createdAt: 1 }]);
  await sync.pass();
  world.files.unshift({ id: 'new-1', createdAt: at() });
  advance(MIN); await sync.pass();
  assert.deepEqual(vault.read().recordings.map(item => [item.fileId, item.state]), [['new-1', 'waiting']]);
  world.calls.length = 0;
  advance(10_000); await sync.pass();
  assert.ok(!world.calls.includes('material:new-1'), 'not asked again before its retry time');
  world.materials.set('new-1', ready('Кодекс, обнови README для Crabrix.'));
  advance(10 * MIN); await sync.pass();
  advance(MIN); await sync.pass();
  assert.deepEqual(vault.read().drafts.map(draft => [draft.agentKey, draft.state]), [['codex', 'ready']]);
  assert.equal(vault.read().recordings[0]!.state, 'read');
});

test('pages are read until the known boundary, so recordings with equal dates on a later page are not lost', async () => {
  const { world, vault, sync, advance } = harness([{ id: 'a', createdAt: 5 }, { id: 'b', createdAt: 5 }, { id: 'c', createdAt: 4 }]);
  await sync.pass();
  world.files.unshift({ id: 'x', createdAt: 9 }, { id: 'y', createdAt: 9 }, { id: 'z', createdAt: 9 });
  advance(MIN); await sync.pass();
  assert.deepEqual(vault.read().recordings.map(item => item.fileId).sort(), ['x', 'y', 'z']);
});

test('a recording without a date, or older than the connection, waits for a person and is never read by itself', async () => {
  const { world, vault, sync, advance } = harness([{ id: 'a', createdAt: 5 }]);
  await sync.pass();
  world.files.unshift({ id: 'undated', createdAt: null }, { id: 'late-old', createdAt: 1 });
  advance(MIN); await sync.pass(); advance(MIN); await sync.pass();
  assert.deepEqual(vault.read().recordings.map(item => [item.fileId, item.state]), [['undated', 'review_only'], ['late-old', 'review_only']]);
  assert.ok(!world.calls.some(call => call.startsWith('material:')));
});

test('a material still missing after a day is shown as stalled for a manual retry', async () => {
  const { world, vault, sync, advance, at } = harness([]);
  await sync.pass();
  world.files.unshift({ id: 'slow', createdAt: at() });
  advance(MIN); await sync.pass();
  for (let elapsed = 0; elapsed <= MATERIAL_PATIENCE_MS; elapsed += 30 * MIN) { advance(30 * MIN); await sync.pass(); }
  assert.equal(vault.read().recordings[0]!.state, 'stalled');
});

test('429 waits as long as asked, 5xx backs off up to half an hour, 401 and 403 stop all background reads', async () => {
  const { world, vault, sync, advance, at } = harness([]);
  world.failNext.push(new SourceError('rate_limited', 5 * MIN));
  await sync.pass();
  assert.equal(vault.read().source!.health.status, 'backoff');
  world.calls.length = 0; advance(4 * MIN); await sync.pass();
  assert.deepEqual(world.calls, [], 'nothing before Retry-After');
  const delays: number[] = [];
  for (let index = 0; index < 12; index += 1) {
    world.failNext.push(new SourceError('server'));
    advance(31 * MIN); await sync.pass();
    delays.push(vault.read().source!.health.until! - at());
  }
  assert.ok(delays.every((delay, index) => delay > 0 && delay <= 30 * MIN && (index === 0 || delay >= delays[index - 1]!)));
  assert.equal(delays.at(-1), 30 * MIN, 'capped at half an hour');
  advance(31 * MIN); await sync.pass();
  assert.equal(vault.read().source!.health.status, 'ok', 'recovers by itself');
  world.failNext.push(new SourceError('auth'));
  advance(MIN); await sync.pass();
  world.calls.length = 0; advance(60 * MIN); await sync.pass();
  assert.deepEqual([vault.read().source!.health.status, world.calls], ['reconnect', []]);
});

test('Sync now during a pass shares it; an inbox that is off or unreadable makes no request at all', async () => {
  const { world, vault, sync } = harness([{ id: 'a', createdAt: 1 }]);
  await Promise.all([sync.pass(), sync.pass()]);
  assert.deepEqual(world.calls, ['list:start']);
  vault.update(state => { state.source!.enabled = false; return { changed: true, value: 0 }; });
  world.calls.length = 0; await sync.pass();
  assert.deepEqual(world.calls, []);
  const unreadable: Vault = { read: () => { throw new VaultError('unreadable', 'damaged'); }, update: () => { throw new VaultError('unreadable', 'damaged'); } };
  const broken = createSync({ source: fakeSource(world), vault: unreadable, settings: () => settings, clock: () => 0 });
  const result = await broken.pass();
  assert.deepEqual([result.status, world.calls], ['blocked', []]);
});
