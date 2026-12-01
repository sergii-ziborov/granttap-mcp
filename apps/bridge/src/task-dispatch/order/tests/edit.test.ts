import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { generateKeyPair } from '../../../../../../packages/core/crypto';
import { ids, queueFixture as fixture } from './fixture';

const picture = { name: 'shot.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' };

test('a queued message the computer holds is handed to its agent with the text the person gave it', async t => {
  const f = fixture(t);
  for (const n of [1, 2]) f.stage(n);
  const answer = f.edit(2, 'Check the sample shop twice');
  assert.equal(answer.phase, 'completed');
  assert.equal(answer.reason, undefined);
  assert.deepEqual(answer.job, { jobId: 'order-job-02', messageId: 'order-message-02', queuedAt: f.base + 2_000,
    started: false, text: 'Check the sample shop twice' });
  await f.drain(2);
  assert.deepEqual(f.handed.map(job => [job.jobId, job.operation.text]),
    [['order-job-01', 'Synthetic 1'], ['order-job-02', 'Check the sample shop twice']]);
  assert.equal(f.queue().inbox.status('order-job-02')?.phase, 'completed');
});

test('only the text changes: attachments stay, and text the message cannot carry is refused', async t => {
  const f = fixture(t);
  f.stage(1, 'chat', f.phone, { operation: { type: 'user.message', sessionId: 'chat', messageId: 'order-message-01',
    text: 'With a picture', createdAt: f.base + 1_000, attachments: [picture] } });
  f.stage(2);
  const blank = f.edit(2, '   ');
  assert.deepEqual([blank.phase, blank.reason, blank.job?.text], ['refused', 'invalid', 'Synthetic 2'],
    'a message without attachments needs words');
  assert.equal(f.edit(2, 'x'.repeat(32_001)).reason, 'invalid');
  assert.equal(f.edit(1, '').phase, 'completed', 'a picture can go on its own');
  await f.drain(2);
  const [first] = f.handed;
  assert.equal(first?.operation.text, '');
  assert.deepEqual(first?.operation.attachments, [picture]);
  assert.equal(f.handed[1]?.operation.text, 'Synthetic 2');
});

test('a started, released or foreign message refuses the edit and keeps its text', async t => {
  const f = fixture(t), stranger = generateKeyPair().publicKey;
  for (const n of [1, 2]) f.stage(n);
  f.stage(3, 'chat', stranger);
  f.stage(4, 'other-chat');
  f.stage(5, 'chat', f.phone, { deliveryMode: 'immediate' });
  const { inbox, order } = f.queue();
  inbox.reserveClaim('order-job-01');
  inbox.transition('order-job-01', 'claimed');
  const revision = order.read().revision;
  const started = f.edit(1, 'Too late');
  assert.deepEqual([started.phase, started.reason], ['refused', 'started']);
  assert.deepEqual([started.job?.text, started.job?.started], ['Synthetic 1', true], 'the answer shows the text it runs with');
  assert.equal(f.edit(5, 'Released').reason, 'started', 'a message released with Send now has left the queue');
  assert.deepEqual([f.edit(3, 'Not mine').reason, f.edit(3, 'Not mine').job], ['missing', undefined]);
  assert.equal(f.edit(4, 'Other chat').reason, 'missing');
  assert.equal(f.edit(9, 'Never here').reason, 'missing');
  assert.equal(order.read().revision, revision, 'a refusal saves nothing');
  assert.equal(f.edit(2, 'Still waiting').phase, 'completed');
});

test('the new text outlives a monitor restart and survives a reorder; editing it back forgets it', async t => {
  const f = fixture(t);
  for (const n of [1, 2, 3]) f.stage(n);
  assert.equal(f.edit(1, 'Edited first').phase, 'completed');
  assert.equal(f.edit(3, 'Edited third').phase, 'completed');
  assert.equal(f.reorder([3, 1, 2]).phase, 'completed');
  assert.equal(f.edit(1, 'Synthetic 1').job?.text, 'Synthetic 1', 'its own text again');
  const revision = f.queue().order.read().revision;
  assert.equal(f.edit(1, 'Synthetic 1').phase, 'completed');
  assert.equal(f.queue().order.read().revision, revision, 'the same text again writes nothing');
  f.restart();
  await f.drain(3);
  assert.deepEqual(f.handed.map(job => [job.jobId, job.operation.text]),
    [['order-job-03', 'Edited third'], ['order-job-01', 'Synthetic 1'], ['order-job-02', 'Synthetic 2']]);
});

test('an unreadable texts file hands over the text the message was sent with, and the order still holds', async t => {
  const f = fixture(t);
  for (const n of [1, 2]) f.stage(n);
  assert.equal(f.reorder([2, 1]).phase, 'completed');
  assert.equal(f.edit(2, 'Edited').phase, 'completed');
  writeFileSync(f.queue().order.textsPath, JSON.stringify({ value: { texts: {} }, digest: 'damaged' }));
  f.restart();
  await f.drain(2);
  assert.deepEqual(f.handed.map(job => [job.jobId, job.operation.text]),
    [['order-job-02', 'Synthetic 2'], ['order-job-01', 'Synthetic 1']]);
});

test('an edit that lands while the message is handed over makes it wait, then it goes with the new text', async t => {
  const f = fixture(t);
  f.stage(1);
  let answer: ReturnType<typeof f.edit> | undefined;
  f.during(job => { if (!answer) answer = f.edit(1, 'Changed in time'); assert.equal(job.operation.text, 'Synthetic 1'); });
  await f.drain(1);
  assert.equal(answer?.phase, 'completed');
  assert.deepEqual(f.delivered, [], 'the old text never started');
  assert.equal(f.queue().inbox.get('order-job-01').claimId, undefined);
  f.during(undefined);
  await f.drain(1);
  assert.deepEqual(f.handed.map(job => job.operation.text), ['Changed in time']);

  const g = fixture(t);
  g.stage(1);
  let late: ReturnType<typeof g.edit> | undefined;
  g.after(() => { late = g.edit(1, 'Too late'); });
  await g.drain(1);
  assert.deepEqual([late?.phase, late?.reason, late?.job?.text], ['refused', 'started', 'Synthetic 1']);
  assert.deepEqual(g.handed.map(job => job.operation.text), ['Synthetic 1']);
});

test('an edit the computer cannot save changes nothing and says so', async t => {
  const f = fixture(t);
  f.stage(1);
  // Stands in for a full disk: the texts file cannot be replaced.
  const path = f.queue().order.textsPath;
  mkdirSync(path); writeFileSync(join(path, 'occupied'), '');
  const answer = f.edit(1, 'Not saved');
  assert.deepEqual([answer.phase, answer.reason, answer.job?.text], ['refused', 'unavailable', 'Synthetic 1']);
  await f.drain(1);
  assert.deepEqual(f.handed.map(job => job.operation.text), ['Synthetic 1']);
  assert.deepEqual(f.delivered, ids([1]));
});
