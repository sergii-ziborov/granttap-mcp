import assert from 'node:assert/strict';
import test from 'node:test';
import { createSync, MATERIAL_PATIENCE_MS } from '..';
import { SourceError, type MaterialRead, type RecordingSource } from '../../source/types';
import type { VoiceInboxSettings } from '../..';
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
    async opening(id) {
      world.calls.push(`opening:${id}`);
      const read = world.materials.get(id) ?? { status: 'pending' };
      if (read.status !== 'ready') return read;
      const { transcript, transcriptComplete } = read.material;
      return transcript ? { status: 'ready', segments: transcript.slice(0, 3), complete: transcriptComplete && transcript.length <= 3 }
        : { status: 'pending' };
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

/** Without start phrases every new recording is read; the start phrase tests pass their own. */
function harness(files: World['files'] = [], chosen: VoiceInboxSettings = { ...settings, startPhrases: [] }) {
  const world: World = { files, materials: new Map(), calls: [], failNext: [], pageSize: 2 };
  const vault = memoryVault();
  vault.update(state => { state.source = { id: 'src', ownerAccount: 'acct', externalAccountHash: null, importer: 'mac',
    epoch: 'e1', enabled: true, baseline: null, cursor: null, lastSuccessAt: null, health: { status: 'ok', failures: 0 } };
  return { changed: true, value: 0 }; });
  let now = 1_765_000_000_000;
  const sync = createSync({ source: fakeSource(world), vault, settings: () => chosen, clock: () => now, random: () => 0.5 });
  return { world, vault, sync, advance: (ms: number) => { now += ms; }, at: () => now };
}

const ready = (text: string, ...more: string[]): MaterialRead => ({ status: 'ready', material: { note: null, transcriptComplete: true,
  transcript: [text, ...more].map((line, index) => segment(line, OWNER, 30 + index * 5)) } });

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

test('only a recording that opens with the start phrase is read; a meeting is passed over after its opening', async () => {
  const { world, vault, sync, advance, at } = harness([{ id: 'old', createdAt: 1 }], settings);
  await sync.pass();
  world.files.unshift({ id: 'meeting', createdAt: at() }, { id: 'tasks', createdAt: at() });
  world.materials.set('meeting', ready('Кодекс, обнови README для Crabrix.'));
  world.materials.set('tasks', ready('Грант тап, задачи.', 'Кодекс, обнови README для Crabrix.'));
  world.calls.length = 0;
  advance(MIN); await sync.pass();
  assert.deepEqual(world.calls.filter(call => !call.startsWith('list:')), ['opening:meeting', 'opening:tasks', 'material:tasks']);
  assert.deepEqual(vault.read().recordings.map(item => [item.fileId, item.state, item.reason ?? null]),
    [['meeting', 'skipped', 'no_start_phrase'], ['tasks', 'read', null]]);
  assert.deepEqual(vault.read().drafts.map(draft => [draft.fileId, draft.agentKey]), [['tasks', 'codex']]);
});

test('a phrase misheard and fixed in PLAUD within hours is picked up; an opening still being written waits', async () => {
  const { world, vault, sync, advance, at } = harness([{ id: 'old', createdAt: 1 }], settings);
  await sync.pass();
  world.files.unshift({ id: 'fixed', createdAt: at() }, { id: 'long', createdAt: at() });
  world.materials.set('fixed', ready('Гарантия, задачи.', 'Кодекс, обнови README для Crabrix.'));
  world.materials.set('long', ready('Так.', 'Ага.', 'Ну.', 'Слышно?'));
  advance(MIN); await sync.pass();
  assert.deepEqual(vault.read().recordings.map(item => item.state), ['skipped', 'waiting']);
  world.materials.set('fixed', ready('ГрантТап, задачи.', 'Кодекс, обнови README для Crabrix.'));
  advance(10 * MIN); await sync.pass();
  assert.equal(vault.read().recordings[0]!.state, 'skipped', 'not checked again sooner than half an hour');
  advance(25 * MIN); await sync.pass();
  assert.deepEqual([vault.read().recordings[0]!.state, vault.read().drafts.length], ['read', 1]);
  world.materials.set('quiet', ready('Посмотрим цифры за неделю.'));
  world.files.unshift({ id: 'quiet', createdAt: at() });
  advance(MIN); await sync.pass();
  advance(7 * 60 * MIN); await sync.pass();
  world.calls.length = 0;
  advance(30 * MIN); await sync.pass();
  assert.ok(!world.calls.includes('opening:quiet'), 'after six hours a passed-over recording is not read again');
});
