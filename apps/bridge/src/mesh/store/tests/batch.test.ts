import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { MeshStore } from '..';

function storePath(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'granttap-batch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, 'mesh.json');
}

const project = (id: string) => ({ projectId: id, name: id, canonicalRepositoryId: `repo-${id}`, createdAt: 1 });
const ids = (path: string) => (JSON.parse(readFileSync(path, 'utf8')) as { projects: { projectId: string }[] }).projects
  .map(row => row.projectId).sort();

test('a batch writes once, when it ends, and not at all when nothing changed', t => {
  const path = storePath(t), store = new MeshStore(path, () => 20);
  store.upsertProject(project('first'));
  const before = statSync(path, { bigint: true });
  store.batch(() => {
    for (let n = 0; n < 10; n += 1) store.upsertProject(project(`chat-${n}`));
    store.batch(() => store.upsertProject(project('inner')));
    assert.equal(statSync(path, { bigint: true }).mtimeNs, before.mtimeNs, 'nothing is written half way');
    assert.ok(store.project('chat-9') && store.project('inner'), 'this process sees its own changes');
  });
  assert.equal(ids(path).length, 12);
  const after = statSync(path, { bigint: true });
  store.batch(() => store.upsertProject(project('first')));
  const same = statSync(path, { bigint: true });
  assert.deepEqual([same.ino, same.mtimeNs], [after.ino, after.mtimeNs]);
});

test("another process's write during a batch is kept, and so are the changes before an error", t => {
  const path = storePath(t), store = new MeshStore(path, () => 20), other = new MeshStore(path, () => 20);
  store.upsertProject(project('first'));
  assert.throws(() => store.batch(() => {
    store.upsertProject(project('mine'));
    other.upsertProject(project('theirs'));
    throw new Error('a chat could not be read');
  }), /could not be read/);
  assert.deepEqual(ids(path), ['first', 'mine', 'theirs']);
  store.upsertProject(project('later'));
  assert.deepEqual(ids(path), ['first', 'later', 'mine', 'theirs'], 'the store writes by itself again');
});
