import assert from 'node:assert/strict';
import test from 'node:test';
import { MachineHeartbeat, Payload, TaskQueueEdit, TaskQueueEditResult } from '../../schema';

const request = { type: 'task.queue.edit', requestId: 'edit', sessionId: 'chat', jobId: 'queued-job-01',
  text: '  keep this indentation\n', createdAt: 1 };
const job = { jobId: 'queued-job-01', messageId: 'message-01', queuedAt: 1_000, started: false, text: 'New words' };
const result = { type: 'task.queue.edit.result', requestId: 'edit', sessionId: 'chat', jobId: 'queued-job-01',
  phase: 'completed', job, createdAt: 2 };

test('an edit names one queued job and carries only its new text, whitespace kept', () => {
  assert.equal(Payload.parse(request).type, 'task.queue.edit');
  assert.equal(TaskQueueEdit.parse(request).text, request.text);
  assert.equal(TaskQueueEdit.safeParse({ ...request, text: '' }).success, true, 'a picture can go on its own');
  assert.equal(TaskQueueEdit.safeParse({ ...request, text: 'x'.repeat(32_001) }).success, false);
  assert.equal(TaskQueueEdit.safeParse({ ...request, jobId: '../escape' }).success, false);
  assert.equal(TaskQueueEdit.safeParse({ ...request, attachments: [] }).success, false, 'attachments are not edited');
});

test('the answer is the job with its new text, or a refusal with its reason and the job as still held', () => {
  assert.equal(Payload.parse(result).type, 'task.queue.edit.result');
  assert.equal(TaskQueueEditResult.safeParse({ ...result, job: undefined }).success, false, 'a completed edit shows the job');
  assert.equal(TaskQueueEditResult.safeParse({ ...result, phase: 'refused' }).success, false, 'a refusal says why');
  assert.equal(TaskQueueEditResult.safeParse({ ...result, phase: 'refused', reason: 'missing', job: undefined }).success, true);
  assert.equal(TaskQueueEditResult.safeParse({ ...result, phase: 'refused', reason: 'started',
    job: { ...job, started: true } }).success, true);
  assert.equal(TaskQueueEditResult.safeParse({ ...result, job: { ...job, jobId: 'queued-job-02' } }).success, false,
    'the job is the one asked about');
  assert.equal(TaskQueueEditResult.safeParse({ ...result, job: { ...job, attachments: [] } }).success, false);
});

test('only a computer that says so in its heartbeat takes edits; older heartbeats still parse', () => {
  const beat = { type: 'machine.heartbeat', machine: 'Mac', createdAt: 1, taskQueueReorder: true };
  assert.equal(MachineHeartbeat.parse(beat).taskQueueEdit, undefined);
  assert.equal(MachineHeartbeat.parse({ ...beat, taskQueueEdit: true }).taskQueueEdit, true);
});
