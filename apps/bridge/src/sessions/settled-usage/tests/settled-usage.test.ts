import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionInfo } from '../../../../../../packages/protocol/schema';
import { settledObservations } from '..';

const chat = (over: Partial<SessionInfo> = {}) => ({ agent: 'claude', sessionId: 'settled-chat', state: 'idle', lastActivityAt: 10, ...over }) as SessionInfo;

test('an idle chat is read once until it goes on, and a chat without tools is not looked for again', () => {
  let reads = 0;
  const read = () => { reads += 1; return []; };
  const first = settledObservations(chat(), read, 1_000);
  assert.equal(settledObservations(chat(), read, 2_000), first, 'the same list, so what is derived from it stays');
  assert.equal(reads, 1);
  settledObservations(chat({ lastActivityAt: 11 }), read, 3_000);
  assert.equal(reads, 2);
  settledObservations(chat({ lastActivityAt: 11, agent: 'grok' }), read, 3_000);
  assert.equal(reads, 3, 'another agent has its own chat of that name');
  settledObservations(chat({ lastActivityAt: 11 }), read, 3_000 + 15 * 60_000);
  assert.equal(reads, 4, 'read again now and then');
});

test('a working chat and one with background work are always read', () => {
  let reads = 0;
  const read = () => { reads += 1; return []; };
  for (const session of [chat({ state: 'working' }), chat({ backgroundTasks: 1 } as Partial<SessionInfo>)]) {
    settledObservations(session, read, 1);
    settledObservations(session, read, 2);
  }
  assert.equal(reads, 4);
});
