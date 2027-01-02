import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPair } from '../../../../../../packages/core/crypto';
import { storeAttachment } from '../../../delivery/attachment-store';
import { handleDeliveryReceiptQuery } from '../../../monitor/message-delivery/status-query';
import { directComputer } from './fixture';

test('messages a phone leaves with its computer wait for the chat, run in order without the phone and outlive a restart', async t => {
  const f = directComputer(t);
  f.start('working');
  for (const n of [1, 2, 3]) assert.equal(await f.write(n), true);
  assert.deepEqual([f.told(1), f.told(2), f.told(3)], [['arrived'], ['arrived'], ['arrived']]);
  assert.equal(f.inbox().pendingRecords().length, 3);
  assert.equal(f.delivered.length, 0, 'a working chat keeps them waiting');

  f.stop();
  assert.equal(await f.write(4), false, 'with no monitor holding the queue the message stays with the phone');
  f.start('idle');
  await f.until(() => f.told(3).includes('accepted'));
  assert.deepEqual(f.texts(), ['Synthetic 1', 'Synthetic 2', 'Synthetic 3']);
  await f.until(() => f.inbox().pendingRecords().length === 0);
  assert.deepEqual(f.relayCalls, [], 'no relay is asked about a job it never held');
});

test('a message sent again is one job, and afterwards only its outcome is repeated', async t => {
  const f = directComputer(t);
  f.start('working');
  await f.write(1); await f.write(1);
  assert.deepEqual(f.told(1), ['arrived', 'arrived'], 'a lost confirmation is given again');
  assert.equal(f.inbox().pendingRecords().length, 1);
  f.setState('idle');
  await f.until(() => f.inbox().pendingRecords().length === 0);
  const before = f.told(1).length;
  await f.write(1);
  await handleDeliveryReceiptQuery(f.client as never, { type: 'delivery.receipt.query', messageId: f.id(1),
    sessionId: 'chat', createdAt: Date.now() }, f.phone);
  assert.deepEqual(f.told(1).slice(before), ['accepted', 'accepted']);
  assert.equal(f.delivered.length, 1);
});

test('a message the agent refuses tells the phone why and does not stop the ones behind it', async t => {
  const f = directComputer(t);
  f.start('working');
  await f.write(1); await f.write(2);
  f.answer(async (job, beforeStart) => {
    if (job.jobId === f.id(1)) return 'provider_unavailable';
    await beforeStart(); f.delivered.push(job); return 'accepted';
  });
  f.setState('idle');
  await f.until(() => f.told(2).includes('accepted'));
  assert.deepEqual(f.told(1), ['arrived', 'This agent is not available on the computer.']);
  await f.until(() => f.inbox().pendingRecords().length === 0);
  const before = f.told(1).length;
  await f.write(1);
  assert.deepEqual(f.told(1).slice(before), ['This agent is not available on the computer.'], 'asked again, it says the same');
});

test('a scheduled message waits for its time without holding the others', async t => {
  const f = directComputer(t);
  f.start('idle');
  await f.write(1, { queue: { place: f.base + 1, notBefore: Date.now() + 3_600_000 } });
  await f.write(2);
  await f.until(() => f.told(2).includes('accepted'));
  assert.deepEqual(f.texts(), ['Synthetic 2']);
  assert.equal((await f.control(1, 'release'))?.phase, 'completed');
  await f.until(() => f.texts().length === 2);
});

test('files sent ahead of a waiting message are kept with it', async t => {
  const f = directComputer(t);
  f.start('working');
  const ref = { attachmentId: 'picture-01', name: 'a.png', mimeType: 'image/png' };
  await f.write(1, { attachmentRefs: [ref] });
  assert.deepEqual(f.told(1), ['attachment-missing'], 'the phone sends it again with its files inside');
  storeAttachment({ type: 'user.attachment', ...ref, data: 'aGk=', createdAt: Date.now() }, f.config.room);
  await f.write(1, { text: '', attachmentRefs: [ref] });
  f.setState('idle');
  await f.until(() => f.delivered.length === 1);
  assert.deepEqual(f.delivered[0]?.operation.attachments, [{ name: 'a.png', mimeType: 'image/png', data: 'aGk=' }]);
});

test('only the phone that wrote a message cancels or releases it, until it starts', async t => {
  const f = directComputer(t), stranger = generateKeyPair().publicKey;
  f.start('working');
  for (const n of [1, 2, 3]) await f.write(n);
  assert.equal(await f.write(4, {}, stranger), false);
  assert.equal(await f.control(1, 'cancel', stranger), undefined);
  assert.equal((await f.control(2, 'cancel'))?.phase, 'completed');
  assert.equal((await f.control(2, 'cancel'))?.phase, 'completed', 'asked again, it is still cancelled');
  assert.equal((await f.control(2, 'release'))?.reason, 'missing');
  assert.equal((await f.control(3, 'release'))?.phase, 'completed');
  await f.until(() => f.told(3).includes('accepted'));
  assert.deepEqual(f.texts(), ['Synthetic 3'], 'Send now does not wait for the working chat');
  assert.equal((await f.control(3, 'cancel'))?.reason, 'started');
  assert.equal((await f.control(9, 'cancel'))?.reason, 'missing');
  await f.write(2);
  f.setState('idle');
  await f.until(() => f.texts().length === 2);
  assert.deepEqual(f.texts(), ['Synthetic 3', 'Synthetic 1'], 'a cancelled message does not come back');
});

test('a message the queue cannot keep is refused at once', async t => {
  const f = directComputer(t);
  f.start('idle');
  await f.write(1, { text: 'x'.repeat(32_001) });
  await f.write(2, { queue: { place: f.base, notBefore: Date.now() + 60 * 86_400_000 } });
  for (const n of [1, 2]) assert.deepEqual(f.told(n), ['This computer could not put the message in its queue.']);
  assert.equal(f.inbox().pendingRecords().length, 0);
});
