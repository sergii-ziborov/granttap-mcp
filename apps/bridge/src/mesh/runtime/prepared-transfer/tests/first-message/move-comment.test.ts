import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { MeshEvent, MeshHandoffPrepare, SessionInfo, UserMessage } from '../../../../../../../../packages/protocol/schema';
import { MeshStore } from '../../../../store';
import { createMeshRuntime } from '../../..';
import type { MeshRuntimeDependencies } from '../../../dependencies';
import { PreparedTaskTransfers, TransferContinuations, transferDigest } from '../../../../../task-transfer';
import { execFileSync } from 'node:child_process';

type Queued = { scope: { sessionId: string; provider: string; taskId?: string }; message: UserMessage; notBefore: number; createdAt: number };

function fixture(t: test.TestContext, overrides: Partial<MeshRuntimeDependencies> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'granttap-move-comment-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args]);
  git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'base');
  const store = new MeshStore(join(root, 'mesh.json')), transfers = new PreparedTaskTransfers(join(root, 'transfers'));
  const sessions: SessionInfo[] = [{ sessionId: 'source', agent: 'codex', cwd: root, state: 'idle', title: 'Update the README',
    startedAt: 1, lastActivityAt: 2, tokensSession: 0, tokensLastTurn: 0 }];
  const queued: Queued[] = [], events: MeshEvent[] = [];
  let sequence = 0;
  const runtime = createMeshRuntime({ store: () => store, sessions: () => sessions, computer: () => 'mac', now: Date.now,
    eventId: () => `event-${sequence++}`, providerEnabled: () => true, transfers: () => transfers,
    continuations: () => new TransferContinuations(join(root, 'continuations')),
    captureTransferContext: async (_, facts) => {
      const context = JSON.stringify({ version: 1, facts, entries: [] });
      return { context, hash: transferDigest(context) };
    },
    start: async () => { throw new Error('The queue starts the agent, never the preparation'); },
    deliver: async () => ({ ok: true, text: '' }), hasCommit: () => true, fetch: () => false,
    push: () => ({ ok: true, remote: 'origin' }), worktree: () => ({ path: join(root, 'isolated'), branch: 'granttap/isolated' }),
    queueFirstMessage: async (scope, message, notBefore, createdAt) => { queued.push({ scope, message, notBefore, createdAt }); },
    send: async (_, event) => { events.push(event as MeshEvent); }, ...overrides });
  const source = runtime.catalog(sessions)[0]!;
  const move = (input: Partial<MeshHandoffPrepare>) => runtime.prepare({} as never, { type: 'mesh.handoff.prepare',
    sessionId: 'source', projectId: source.projectId!, taskId: source.taskId!, targetProvider: 'claude', targetComputer: 'mac',
    prepareOnly: true, createdAt: Date.now(), ...input });
  return { runtime, transfers, queued, events, move };
}

test('the comment of a move is the first message of the new chat, with the chosen model and effort', async t => {
  const f = fixture(t);
  assert.equal(await f.move({ userComment: '  Codex did not finish the design. Finish the task  ', targetModel: 'opus', targetEffort: 'high' }), true);
  const chat = f.transfers.catalog([])[0]!;
  assert.equal(f.queued.length, 1);
  const [{ scope, message, notBefore, createdAt }] = f.queued as [Queued];
  assert.deepEqual([scope.sessionId, scope.provider, scope.taskId], [chat.sessionId, 'claude', chat.taskId]);
  assert.deepEqual([message.text, message.sessionId, message.model, message.effort],
    ['Codex did not finish the design. Finish the task', chat.sessionId, 'opus', 'high']);
  assert.equal(message.cwd, chat.cwd);
  assert.deepEqual([notBefore, createdAt], [chat.startedAt, chat.startedAt]);
  // The same accepted request handled again names the same chat and asks for nothing more.
  await f.runtime.handle({} as never, f.events[0]!);
  assert.equal(f.queued.length, 1);
});

test('a move without a comment waits for a message, and an unusable queue does not undo the move', async t => {
  const silent = fixture(t);
  assert.equal(await silent.move({}), true);
  assert.deepEqual(silent.queued, []);
  const broken = fixture(t, { queueFirstMessage: async () => { throw new Error('Synthetic full disk'); } });
  assert.equal(await broken.move({ userComment: 'Finish it' }), true);
  assert.equal(broken.transfers.catalog([])[0]?.state, 'idle');
});

test('another computer receives the comment with the task and starts there', async t => {
  let forwarded: unknown;
  const f = fixture(t, { dispatchPreparedTransfer: async (_event, _session, _confirm, first) => { forwarded = first; return true; } });
  assert.equal(await f.move({ targetComputer: 'other-mac', userComment: 'Finish it', targetModel: 'opus', targetEffort: 'low' }), true);
  assert.deepEqual(forwarded, { text: 'Finish it', model: 'opus', effort: 'low' });
  assert.deepEqual(f.queued, [], 'this computer starts nothing');
});
