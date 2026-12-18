import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Payload, VoiceInboxResult, VoiceSourceStatus } from '../../../../../../packages/protocol/schema';
import { deviceOpener, handleVoiceInbox, listCards, receiveSignIn, routeAgain, type Inbox, type VoiceInboxDeps } from '..';
import { memorySecretStore } from '../../source/plaud/secrets';
import { ingestDrafts, memoryKeyStore, openVault } from '../../store';
import { connected, ids, routed } from '../../store/tests/fixture';
import { OWNER, segment } from '../../extraction/tests/fixtures';

const T = 1_766_000_000_000;

/** A paired computer with a connected inbox in a temporary folder; nothing touches the real Keychain. */
function harness(t: { after: (run: () => void) => void }) {
  const directory = mkdtempSync(join(tmpdir(), 'granttap-voice-service-'));
  const before = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = directory;
  writeFileSync(join(directory, 'machine.json'), JSON.stringify({ room: 'paired-room', role: 'machine', peerPublicKey: 'phone' }));
  t.after(() => {
    if (before === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = before;
    rmSync(directory, { recursive: true, force: true });
  });
  let inbox: Inbox = { vault: openVault(join(directory, 'voice.json'), memoryKeyStore()), secrets: memorySecretStore() };
  inbox.vault.update(state => {
    Object.assign(state, connected());
    state.source!.externalAccountHash = 'account-hash';
    ingestDrafts(state, { fileId: 'rec-1', fold: routed([segment('Клод, обнови README для Крабрикса.', OWNER, 60)]), now: T,
      newId: ids });
    return { changed: true, value: null };
  });
  const sent: Array<{ value: Payload; peer: string }> = [], changed: string[][] = [];
  const client = { room: 'paired-room', sendToPeer: async (value: Payload, peer: string) => { sent.push({ value, peer }); } } as never;
  const deps: VoiceInboxDeps = { inbox: () => inbox, clock: () => T + 1_000, syncNow: async () => undefined,
    changed: list => { changed.push(list); } };
  const ask = (payload: Record<string, unknown>, peer: string | null = 'phone') =>
    handleVoiceInbox(client, { createdAt: T, ...payload } as Payload, peer ?? undefined, deps);
  const last = <K extends Payload['type']>(type: K) => sent.filter(item => item.value.type === type).at(-1)?.value as
    Extract<Payload, { type: K }>;
  /** The same state file opened with another key, as after the Keychain item was lost. */
  const loseKey = () => { inbox = { vault: openVault(join(directory, 'voice.json'), memoryKeyStore()), secrets: inbox.secrets }; };
  return { get inbox() { return inbox; }, sent, changed, ask, last, loseKey };
}

test('only this computer\'s paired devices reach its inbox, and answers go to the asking device only', async t => {
  const { ask, sent } = harness(t);
  const list = { type: 'voice.inbox.list', requestId: 'list-1' };
  assert.equal(await ask(list, null), false);
  assert.equal(await ask(list, 'stranger'), false);
  assert.equal(await ask({ type: 'voice.inbox.changed', epoch: 'e1', changedIds: [] }), false, 'a notice is not a request');
  assert.equal(sent.length, 0);
  assert.equal(await ask(list), true);
  const result = sent[0]!.value as VoiceInboxResult;
  assert.deepEqual([sent[0]!.peer, result.requestId, result.epoch, result.cards.map(card => [card.state, card.provider, card.text])],
    ['phone', 'list-1', 'e1', [['ready', 'claude', 'обнови README для Крабрикса.']]]);
});

test('the device sets up routing, then runs a card: decide reserves it, the device sends it and reports back', async t => {
  const { ask, last, inbox, changed } = harness(t);
  const settings = { ownerLabels: [OWNER], projects: [{ id: 'p_crabrix', name: 'Crabrix' }],
    computers: [{ id: 'mac-studio', name: 'Mac Studio', providers: ['claude'] }], defaultComputer: 'mac-studio' };
  assert.equal(await ask({ type: 'voice.inbox.settings', requestId: 'set-1', settings }), true);
  const status = last('voice.source.status') as VoiceSourceStatus;
  assert.deepEqual([status.requestId, status.status, status.configured, status.pending], ['set-1', 'ok', true, 1]);
  assert.deepEqual(inbox.vault.read().settings, settings);
  const card = inbox.vault.read().drafts[0]!;
  assert.deepEqual([card.route.computerId, card.route.computerVia, card.revision], ['mac-studio', 'default', 2],
    'a card read before the settings is routed by them');
  assert.deepEqual(changed, [[card.id]], 'and every device hears which card changed');
  await ask({ type: 'voice.inbox.decide', requestId: 'run-1', commandId: 'run-command-1', draftId: card.id,
    expectedRevision: card.revision, epoch: 'e1', payloadDigest: card.payloadDigest, action: 'run' });
  const decided = last('voice.inbox.result');
  assert.equal(decided.decision?.outcome, 'accepted');
  const operationId = decided.decision?.outcome === 'accepted' ? decided.decision.operationId! : '';
  assert.match(operationId, /^vo_[a-f0-9]{32}$/);
  assert.equal(decided.cards[0]!.state, 'approved');
  await ask({ type: 'voice.inbox.delivery', requestId: 'sent-1', draftId: card.id, operationId, outcome: 'sent', messageId: 'msg-1' });
  assert.equal(last('voice.inbox.result').cards[0]!.state, 'sent');
  assert.equal(inbox.vault.read().outbox[0]!.status, 'sent');
  await ask({ type: 'voice.inbox.delivery', requestId: 'sent-2', draftId: card.id, operationId, outcome: 'failed' });
  assert.equal(last('voice.inbox.result').cards[0]!.state, 'sent', 'a later report changes nothing');
  assert.deepEqual(changed.at(-1), [card.id]);
  assert.equal(listCards(inbox.vault.read(), {}, T + 2_000).cards.length, 0, 'a sent card leaves the pending list');
});

test('pause, resume and disconnect answer with the source as it now stands', async t => {
  const { ask, last, inbox } = harness(t);
  const manage = async (action: string) => {
    await ask({ type: 'voice.source.manage', requestId: `m-${action}`, source: 'plaud', action });
    await new Promise(resolve => setImmediate(resolve));
    return last('voice.source.status');
  };
  assert.equal((await manage('pause')).status, 'paused');
  assert.equal((await manage('resume')).status, 'ok');
  inbox.secrets.write('{"tokens":{}}');
  const gone = await manage('disconnect');
  assert.deepEqual([gone.status, gone.epoch, inbox.secrets.read()], ['not_connected', undefined, null]);
});

test('the PLAUD page opens on the device, and its redirect reaches only the loopback port this sign-in waits on', async t => {
  const hits: string[] = [];
  const server = createServer((request, response) => { hits.push(request.url ?? ''); response.end('ok'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  const requests: Array<{ id: string; callbackPort?: number; url: string }> = [];
  const open = deviceOpener('phone', async request => { requests.push(request); }, () => T);
  const page = new URL('https://web.plaud.ai/oauth/authorize');
  page.searchParams.set('redirect_uri', `http://127.0.0.1:${port}/callback`);
  open(page);
  assert.deepEqual([requests[0]!.callbackPort, requests[0]!.url], [port, page.href]);
  const id = requests[0]!.id;
  assert.equal(await receiveSignIn({ type: 'signin.result', id, outcome: 'completed', createdAt: T,
    callback: { path: '/callback', query: 'code=c1&state=s1' } }, 'another-phone', () => T), false, 'only the device it opened on');
  assert.equal(await receiveSignIn({ type: 'signin.result', id, outcome: 'completed', createdAt: T,
    callback: { path: '/callback', query: 'code=c1&state=s1' } }, 'phone', () => T), true);
  assert.equal(await receiveSignIn({ type: 'signin.result', id, outcome: 'completed', createdAt: T }, 'phone', () => T), false,
    'answered once');
  open(page);
  await receiveSignIn({ type: 'signin.result', id: requests[1]!.id, outcome: 'cancelled', createdAt: T }, 'phone', () => T);
  assert.deepEqual(hits, ['/callback?code=c1&state=s1', '/callback?state=cancelled'], 'a cancelled page ends the wait at once');
});

test('a state this computer cannot open is answered as a failure, not left without a reply', async t => {
  const { ask, last, loseKey } = harness(t);
  loseKey();
  assert.equal(await ask({ type: 'voice.inbox.list', requestId: 'list-lost' }), true);
  const answer = last('voice.inbox.result');
  assert.deepEqual([answer.requestId, answer.phase, answer.cards.length], ['list-lost', 'failed', 0]);
});

test('each pass routes open cards by the settings the device sent, and only once something changed', async t => {
  const { inbox } = harness(t);
  assert.deepEqual(routeAgain(inbox, T + 2_000), [], 'nothing is routed before a device sent its settings');
  const card = inbox.vault.read().drafts[0]!;
  inbox.vault.update(state => {
    state.settings = { ownerLabels: [], projects: [{ id: 'p_crabrix', name: 'crabrix' }],
      computers: [{ id: 'mac-studio', name: 'Mac Studio', providers: ['claude'] }] };
    Object.assign(state.drafts[0]!, { route: { provider: 'claude', agentVia: 'builtin' }, reasons: ['project_unresolved'],
      state: 'needs_selection' });
    return { changed: true, value: null };
  });
  assert.deepEqual(routeAgain(inbox, T + 3_000), [card.id]);
  const routed = inbox.vault.read().drafts[0]!;
  assert.deepEqual([routed.state, routed.route.projectId, routed.route.computerId], ['ready', 'p_crabrix', 'mac-studio'],
    'a folder name the device sent is found from "Крабрикса"');
  assert.deepEqual(routeAgain(inbox, T + 4_000), [], 'a second pass changes nothing');
});

test('a device that has the cards asks only for those changed since its marker, newest first and a few at most', async t => {
  const { ask, last, inbox } = harness(t);
  const more = (index: number) => `vd_${String(index).padStart(16, '0')}`;
  inbox.vault.update(state => {
    const base = state.drafts[0]!;
    for (let index = 1; index <= 7; index += 1) {
      state.drafts.push({ ...structuredClone(base), id: more(index), updatedAt: T + index * 10 });
    }
    state.drafts[3]!.state = 'rejected';
    return { changed: true, value: null };
  });
  const page = listCards(inbox.vault.read(), { since: T + 15, limit: 5 }, T + 1_000);
  assert.deepEqual(page.cards.map(card => card.id), [7, 6, 5, 4, 3].map(more));
  assert.equal(page.nextCursor, undefined, 'the older changes are left: the device takes the newest few only');
  assert.equal(page.cards.at(-1)!.state, 'rejected', 'a card settled since the marker comes too, so the device drops it');
  assert.deepEqual(listCards(inbox.vault.read(), { since: T + 70, limit: 5 }, T + 1_000).cards, [], 'nothing new, nothing sent');
  assert.equal(await ask({ type: 'voice.inbox.list', requestId: 'since-1', since: T + 55, limit: 5 }), true);
  assert.deepEqual(last('voice.inbox.result').cards.map(card => card.id), [7, 6].map(more));
});
