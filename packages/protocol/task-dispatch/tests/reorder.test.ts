import assert from 'node:assert/strict';
import test from 'node:test';
import { MachineHeartbeat, Payload, TaskQueueReorder, TaskQueueReorderResult } from '../../schema';

const request = { type: 'task.queue.reorder', requestId: 'reorder', sessionId: 'chat',
  order: ['queued-job-02', 'queued-job-01'], createdAt: 1 };
const result = { type: 'task.queue.reorder.result', requestId: 'reorder', sessionId: 'chat', phase: 'completed',
  queue: [{ jobId: 'queued-job-02', messageId: 'message-02', queuedAt: 1_000, started: false },
    { jobId: 'queued-job-01', queuedAt: 2_000, started: false }], createdAt: 2 };

test('a reorder names two to 32 distinct queued jobs of one chat and nothing else', () => {
  assert.equal(Payload.parse(request).type, 'task.queue.reorder');
  assert.equal(TaskQueueReorder.safeParse({ ...request, order: ['queued-job-01'] }).success, false, 'one job has no order');
  assert.equal(TaskQueueReorder.safeParse({ ...request, order: ['queued-job-01', 'queued-job-01'] }).success, false);
  assert.equal(TaskQueueReorder.safeParse({ ...request, order: ['queued-job-01', '../escape'] }).success, false);
  assert.equal(TaskQueueReorder.safeParse({ ...request, order: Array.from({ length: 33 }, (_, n) => `queued-job-${n + 10}`) })
    .success, false);
  assert.equal(TaskQueueReorder.safeParse({ ...request, text: 'rewrite' }).success, false, 'a reorder cannot change a message');
});

test('the answer is a completed order or a refusal with its reason, and it lists each job once', () => {
  assert.equal(Payload.parse(result).type, 'task.queue.reorder.result');
  assert.equal(TaskQueueReorderResult.safeParse({ ...result, reason: 'started' }).success, false);
  assert.equal(TaskQueueReorderResult.safeParse({ ...result, phase: 'refused' }).success, false, 'a refusal says why');
  assert.equal(TaskQueueReorderResult.safeParse({ ...result, phase: 'refused', reason: 'started' }).success, true);
  assert.equal(TaskQueueReorderResult.safeParse({ ...result, phase: 'refused', reason: 'a-reason-from-later' }).success, true,
    'a newer computer may give a reason this phone does not know yet');
  assert.equal(TaskQueueReorderResult.safeParse({ ...result, queue: [result.queue[0], result.queue[0]] }).success, false);
  assert.equal(TaskQueueReorderResult.safeParse({ ...result, queue: [{ ...result.queue[0], queuedAt: -1 }] }).success, false);
});

test('only a computer that says so in its heartbeat takes reorders; older heartbeats still parse', () => {
  const beat = { type: 'machine.heartbeat', machine: 'Mac', createdAt: 1, taskQueueImmediate: true };
  assert.equal(MachineHeartbeat.parse(beat).taskQueueReorder, undefined);
  assert.equal(MachineHeartbeat.parse({ ...beat, taskQueueReorder: true }).taskQueueReorder, true);
});
