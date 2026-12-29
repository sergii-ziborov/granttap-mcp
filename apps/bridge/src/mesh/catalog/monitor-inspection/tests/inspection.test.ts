import assert from 'node:assert/strict';
import test from 'node:test';
import { createMonitorInspection, inspectedDirectories } from '..';
import type { SessionInfo } from '../../../../../../../packages/protocol/schema';

test('stable metadata is shared across catalog ticks while uncommitted work is freshly observed', async () => {
  let metadataReads = 0, statusReads = 0, dirty = false;
  const prepare = createMonitorInspection({ now: () => 1_000,
    repository: async root => { metadataReads++; return { root, canonicalRepositoryId: 'repo', revision: 'HEAD', worktree: root }; },
    workingTree: async () => { statusReads++; return dirty; } });
  const first = await prepare(['/project', '/project']);
  assert.equal(first.repository('/project').revision, 'HEAD');
  assert.equal(first.workingTree('/project'), false);
  dirty = true;
  const second = await prepare(['/project']);
  assert.equal(second.workingTree('/project'), true, 'Editing without touching the Git index must remain visible');
  assert.equal(statusReads, 2);
  assert.equal(metadataReads, 1, 'An unchanged catalog must not repeatedly spawn Git metadata commands');
});

test('an explicit refresh verifies changed native metadata even within the observation window', async () => {
  let revision = 'old';
  const prepare = createMonitorInspection({ now: () => 1_000,
    repository: async root => ({ root, canonicalRepositoryId: 'repo', revision, worktree: root }),
    workingTree: async () => undefined });
  assert.equal((await prepare(['/project'])).repository('/project').revision, 'old');
  revision = 'new';
  assert.equal((await prepare(['/project'], true)).repository('/project').revision, 'new');
});

test('expired, retired and backwards-clock observations are refreshed without altering older snapshots', async () => {
  let now = 1_000, reads = 0;
  const facts = { root: '/project', canonicalRepositoryId: 'repo', revision: 'old', worktree: '/project' };
  const prepare = createMonitorInspection({ now: () => now,
    repository: async () => { reads++; return facts; }, workingTree: async () => false });
  const old = await prepare(['/project']);
  facts.revision = 'new';
  assert.equal(old.repository('/project').revision, 'old');
  now += 31_000;
  assert.equal((await prepare(['/project'])).repository('/project').revision, 'new');
  assert.equal(reads, 2);
  now = 0;
  await prepare(['/project']);
  assert.equal(reads, 3);
  await prepare([]);
  await prepare(['/project']);
  assert.equal(reads, 4);
});

test('an older in-flight observation cannot overwrite a forced refresh', async () => {
  let reads = 0;
  const finish: Array<(revision: string) => void> = [];
  const prepare = createMonitorInspection({ now: () => 1_000,
    repository: root => new Promise(resolve => { reads++; finish.push(revision => resolve({ root,
      canonicalRepositoryId: 'repo', revision, worktree: root })); }), workingTree: async () => undefined });
  const old = prepare(['/project']), newer = prepare(['/project'], true);
  finish[1]!('new');
  assert.equal((await newer).repository('/project').revision, 'new');
  finish[0]!('old');
  assert.equal((await old).repository('/project').revision, 'old');
  assert.equal((await prepare(['/project'])).repository('/project').revision, 'new');
  assert.equal(reads, 2);
});

test('nested chat directories share one fresh worktree reading and its canonical root projection', async () => {
  let statusReads = 0;
  const prepare = createMonitorInspection({ now: () => 1_000,
    repository: async () => ({ root: '/repository', canonicalRepositoryId: 'repo', worktree: '/repository', revision: 'HEAD' }),
    workingTree: async root => { statusReads++; assert.equal(root, '/repository'); return true; } });
  const snapshot = await prepare(['/repository/one', '/repository/two']);
  assert.equal(snapshot.workingTree('/repository/one'), true);
  assert.equal(snapshot.workingTree('/repository/two'), true);
  assert.equal(snapshot.workingTree('/repository'), true);
  assert.equal(snapshot.repository('/repository').revision, 'HEAD');
  assert.equal(statusReads, 1);
});

test('a checkout only finished chats use is looked at every two minutes, one a current chat uses every time', async () => {
  let now = 1_000;
  const looked: string[] = [];
  const prepare = createMonitorInspection({ now: () => now,
    repository: async root => ({ root, canonicalRepositoryId: root, worktree: root, revision: 'HEAD' }),
    workingTree: async root => { looked.push(root); return false; } });
  const settled = new Set(['/old']);
  await prepare(['/old', '/now'], false, settled);
  await prepare(['/now'], false, new Set());
  await prepare(['/old', '/now'], false, settled);
  assert.deepEqual(looked.filter(root => root === '/old').length, 1, 'A catalog without history must not forget it');
  assert.equal(looked.filter(root => root === '/now').length, 3);
  await prepare(['/old'], true, settled);
  assert.equal(looked.filter(root => root === '/old').length, 2, 'An explicit refresh looks again');
  now += 121_000;
  await prepare(['/old'], false, settled);
  assert.equal(looked.filter(root => root === '/old').length, 3);
  await prepare(['/old'], false, new Set());
  assert.equal(looked.filter(root => root === '/old').length, 4, 'A chat that starts again is watched at once');
});

test('a directory counts as finished only when every chat in it finished a while ago', () => {
  const chat = (patch: Partial<SessionInfo>): SessionInfo => ({ sessionId: 'chat', agent: 'codex', state: 'idle',
    startedAt: 1, lastActivityAt: 1, tokensSession: 0, tokensLastTurn: 0, ...patch });
  const now = 3_600_000;
  const { paths, settled } = inspectedDirectories([chat({ cwd: '/old' }), chat({ cwd: '/shared' }),
    chat({ cwd: '/shared', state: 'working' }), chat({ cwd: '/fresh', lastActivityAt: now - 60_000 }),
    chat({ cwd: '/background', backgroundTasks: 1 })], now);
  assert.deepEqual([...settled], ['/old']);
  assert.deepEqual(new Set(paths), new Set(['/old', '/shared', '/fresh', '/background']));
});
