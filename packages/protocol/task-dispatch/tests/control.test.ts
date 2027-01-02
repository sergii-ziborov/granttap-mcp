import assert from 'node:assert/strict';
import test from 'node:test';
import { MachineHeartbeat, Payload } from '../../schema';

const at = 1_700_000_000_000;

test('a waiting message, its control and the answer survive the wire', () => {
  for (const value of [
    { type: 'user.message', messageId: 'message-01', sessionId: 'chat', text: 'Later', createdAt: at,
      queue: { place: at, notBefore: at + 1 } },
    { type: 'task.queue.control', requestId: 'r', jobId: 'message-01', action: 'release', createdAt: at },
    { type: 'task.queue.control.result', requestId: 'r', jobId: 'message-01', action: 'cancel', phase: 'refused',
      reason: 'started', createdAt: at },
  ]) assert.deepEqual(Payload.parse(value), value);
  assert.equal(MachineHeartbeat.parse({ type: 'machine.heartbeat', machine: 'm', createdAt: at, taskQueueDirect: true })
    .taskQueueDirect, true);
});

test('an answer without the reason its phase needs, or an unknown action, is not read', () => {
  assert.equal(Payload.safeParse({ type: 'task.queue.control.result', requestId: 'r', jobId: 'message-01', action: 'cancel',
    phase: 'refused', createdAt: at }).success, false);
  assert.equal(Payload.safeParse({ type: 'task.queue.control', requestId: 'r', jobId: 'message-01', action: 'hold',
    createdAt: at }).success, false);
});
