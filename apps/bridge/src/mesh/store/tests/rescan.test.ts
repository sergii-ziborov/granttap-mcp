import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MeshStore } from '..';

test('scanning a chat that did nothing writes nothing; its next step is written once', t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-rescan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let now = 100;
  const path = join(root, 'mesh.json'), store = new MeshStore(path, () => now);
  store.upsertProject({ projectId: 'shop', name: 'Shop', canonicalRepositoryId: 'repo', createdAt: 1 });
  const scan = (activeAt: number, state: 'idle' | 'working' = 'idle') => {
    store.upsertTask({ taskId: 'task', projectId: 'shop', title: 'Fix', goal: 'Fix', state: state === 'working' ? 'working' : 'planned',
      ownerSessionId: 'chat', createdAt: 10, updatedAt: activeAt });
    store.linkExecution({ taskId: 'task', sessionId: 'chat', provider: 'claude', computerId: 'mac', workspace: '/shop', activeAt, state, startedAt: 10 });
  };
  const seen = () => { const { tasks, executions } = store.snapshot('shop')!; return { tasks, executions }; };
  scan(50); scan(50);
  const first = seen(), file = statSync(path, { bigint: true });
  now = 500;
  scan(50);
  assert.deepEqual(seen(), first);
  assert.equal(statSync(path, { bigint: true }).mtimeNs, file.mtimeNs);
  scan(400, 'working');
  assert.equal(seen().executions[0]!.activeAt, 400);
  assert.equal(seen().executions[0]!.updatedAt, 500);
  assert.ok(seen().tasks[0]!.revision! > first.tasks[0]!.revision!, 'a Task that moved has a newer revision');
});
