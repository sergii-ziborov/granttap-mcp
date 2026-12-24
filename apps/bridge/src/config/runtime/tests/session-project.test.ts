import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { emptyStoreState, type StoreState } from '../../../mesh/store/state';
import { writeStoreState } from '../../../mesh/store/sync';
import { projectIdForSession } from '../session-project';

const store = (chats: Record<string, string>): StoreState => ({ ...emptyStoreState(),
  tasks: Object.entries(chats).map(([chat, projectId]) => ({ taskId: `task-${chat}`, projectId, title: chat, goal: chat,
    state: 'working' as const, createdAt: 1, updatedAt: 1 })),
  executions: Object.keys(chats).map(chat => ({ taskId: `task-${chat}`, sessionId: chat, provider: 'claude' as const,
    computerId: 'mac', workspace: '/work', startedAt: 1 })) });

test('the project of many chats is answered from one reading, and a new version of the file is read at once', t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-session-project-'));
  const prior = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(() => {
    if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = prior;
    rmSync(root, { recursive: true, force: true });
  });
  const path = join(root, 'project-mesh.json');
  assert.equal(projectIdForSession('chat-a'), undefined, 'no store yet');
  writeStoreState(path, store({ 'chat-a': 'project-1', 'chat-b': 'project-2' }));
  const parse = JSON.parse;
  let read = 0;
  JSON.parse = ((...input: Parameters<typeof parse>) => { read += 1; return parse(...input); }) as typeof parse;
  try {
    for (let round = 0; round < 50; round += 1) {
      assert.equal(projectIdForSession('chat-a'), 'project-1');
      assert.equal(projectIdForSession('chat-b'), 'project-2');
    }
  } finally { JSON.parse = parse; }
  assert.equal(read, 1, 'one hundred questions, one reading');
  // The same size, a moment later: the approval level follows the project, so an old answer is never kept.
  writeStoreState(path, store({ 'chat-a': 'project-3', 'chat-b': 'project-2' }));
  assert.equal(projectIdForSession('chat-a'), 'project-3');
  writeFileSync(path, '{ broken');
  assert.equal(projectIdForSession('chat-a'), null, 'an unreadable store does not leave the earlier answer');
  rmSync(path);
  assert.equal(projectIdForSession('chat-a'), undefined);
});
