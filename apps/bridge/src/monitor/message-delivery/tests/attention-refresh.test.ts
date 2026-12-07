import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Payload } from '../../../../../../packages/protocol/schema';
import { acceptApprovalDecision, registerPendingApproval } from '../../../approvals/state';
import { handleMonitorMessage } from '../../handlers/inbound';

test('opening a notification refreshes pending Cursor questions before slow task discovery', async t => {
  const root = await mkdtemp(join(tmpdir(), 'granttap-attention-refresh-'));
  const prior = process.env.GRANTTAP_CONFIG_DIR; process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(async () => { if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = prior; await rm(root, { recursive: true, force: true }); });
  registerPendingApproval({ type: 'approval.request', requestId: 'cursor-notification-fixture',
    sessionId: 'cursor-task', agent: 'cursor', kind: 'permission', tool: 'Shell', title: 'Synthetic approval',
    risk: 'low', createdAt: Date.now() });
  const sent: Array<{ payload: Payload; peer?: string }> = [];
  const client = { room: 'fixture-room', send: async (payload: Payload, _to: unknown,
    options?: { peerPublicKey?: string }) => { sent.push({ payload, peer: options?.peerPublicKey }); } };
  let publishing = false;
  await handleMonitorMessage(client as never, { type: 'sessions.refresh', createdAt: Date.now() }, {
    leadership: { acquire: () => true }, subscriptions: new Set(), peerPublicKey: 'requesting-phone',
    publish: () => { publishing = true; return new Promise<void>(() => {}); },
  });
  const status = sent.find(row => row.payload.type === 'approvals.status');
  assert.ok(status && status.payload.type === 'approvals.status'
    && status.payload.pending.some(row => row.requestId === 'cursor-notification-fixture'));
  assert.equal(status.peer, 'requesting-phone');
  assert.equal(publishing, true, 'task discovery still proceeds independently');
});

test('a notification gets the exact pending approval and its durable outcome privately', async t => {
  const root = await mkdtemp(join(tmpdir(), 'granttap-attention-exact-'));
  const prior = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(async () => {
    if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = prior;
    await rm(root, { recursive: true, force: true });
  });
  const requestId = 'notification-registry-approval';
  const sessionId = 'fixture-session';
  const createdAt = Date.now();
  const approval = { type: 'approval.request', requestId, sessionId, agent: 'cursor',
    kind: 'permission', tool: 'Shell', title: 'Synthetic approval', risk: 'low', createdAt } as const;
  registerPendingApproval(approval);
  registerPendingApproval({ ...approval, requestId: 'other-approval' });
  const sent: Array<{ payload: Payload; peer?: string; wake?: boolean }> = [];
  const client = { room: 'fixture-room', send: async (payload: Payload, _to: unknown,
    options?: { peerPublicKey?: string; wake?: boolean }) => {
    sent.push({ payload, peer: options?.peerPublicKey, wake: options?.wake });
  } };
  const read = (notificationRequestId = requestId) => handleMonitorMessage(client as never,
    { type: 'sessions.refresh', createdAt: Date.now(), notificationRequestId }, {
      leadership: { acquire: () => true }, subscriptions: new Set(), peerPublicKey: 'requesting-phone',
      publish: async () => { assert.fail('Opening an approval must not wait for task discovery'); },
    });

  await read();
  assert.deepEqual(sent.splice(0), [{ payload: approval, peer: 'requesting-phone', wake: false }]);
  assert.equal(acceptApprovalDecision({ type: 'approval.decision', requestId, sessionId,
    decision: 'deny', decidedBy: 'fixture', decidedAt: Date.now() }).newlyResolved, true);
  await read();
  assert.equal(sent.length, 1);
  const reply = sent[0];
  assert.equal(reply?.peer, 'requesting-phone');
  assert.equal(reply?.wake, false);
  assert.ok(reply?.payload.type === 'approval.resolved');
  assert.equal(reply.payload.requestId, requestId);
  assert.equal(reply.payload.sessionId, sessionId);
  assert.equal(reply.payload.decision, 'deny');

  registerPendingApproval({ ...approval, requestId: 'expired-approval' }, createdAt - 6 * 60_000);
  sent.length = 0;
  await read('expired-approval');
  assert.equal(sent.length, 1);
  const expired = sent[0]?.payload;
  assert.ok(expired?.type === 'approval.resolved');
  assert.equal(expired.requestId, 'expired-approval');
  assert.equal(expired.status, 'expired');
});
