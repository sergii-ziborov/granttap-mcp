import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import type { SessionInfo } from '../../../../../../../packages/protocol/schema';
import { localTaskTransfers } from '../../../../task-transfer';
import { rememberPublishedCatalog } from '../../../../session-catalog';
import { deliveryReceiptStatus } from '../../../../delivery';
import { handleInboundUserMessage } from '../..';
import { readTranscriptHistory } from '../../../../transcript-history';

async function writeProviderFixture(bin: string, provider: 'codex' | 'grok', nativeId: string,
  rollout: string, release: string): Promise<void> {
  await writeFile(bin, `#!${process.execPath}
const fs = require('node:fs');
const write = row => console.log(JSON.stringify(row));
const codex = ${provider === 'codex'};
const id = codex ? ${JSON.stringify(nativeId)} : process.argv[process.argv.indexOf('--session-id') + 1];
const rollout = ${JSON.stringify(rollout)};
const persist = (type, payload) => fs.appendFileSync(rollout, JSON.stringify({
  type, payload, timestamp:new Date().toISOString()
}) + '\\n');
if (codex) {
  persist('session_meta', {id, cwd:process.cwd(), originator:'codex_exec'});
  persist('event_msg', {type:'task_started', turn_id:'first'});
  persist('response_item', {type:'message', role:'assistant', phase:'commentary',
    content:[{type:'output_text', text:'Synthetic observed activity'}]});
  write({type:'thread.started', thread_id:id});
  write({type:'turn.started'});
  write({type:'item.completed', item:{type:'agent_message',text:'Synthetic observed activity'}});
} else {
  write({type:'thought',data:'Synthetic observed activity'});
}
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(release)})) return;
  clearInterval(timer);
  if (codex) {
    persist('event_msg', {type:'task_complete', turn_id:'first', last_agent_message:'Synthetic final answer'});
    write({type:'item.completed', item:{type:'agent_message',text:'Synthetic final answer'}});
    write({type:'turn.completed'});
  } else {
    write({type:'result',result:'Synthetic final answer',sessionId:id});
  }
}, 20);
`, { mode: 0o755 });
}

for (const [provider, transferred] of [['grok', true], ['codex', true], ['codex', false]] as const) {
  test(`a ${transferred ? 'transferred' : 'resumed'} ${provider} turn publishes correlated start before its response`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'granttap-live-first-turn-'));
    const workspace = join(root, 'worktree'), release = join(root, 'release'), bin = join(root, `${provider}.cjs`);
    await mkdir(workspace);
    const [year, month, day] = new Date().toISOString().slice(0, 10).split('-');
    const logs = join(root, 'sessions');
    const rolloutDir = join(logs, year!, month!, day!);
    const nativeId = 'native-codex-chat';
    const rollout = join(rolloutDir, `rollout-fixture-${nativeId}.jsonl`);
    await mkdir(rolloutDir, { recursive: true });
    await writeProviderFixture(bin, provider, nativeId, rollout, release);
    const binVariable = provider === 'codex' ? 'GRANTTAP_CODEX_BIN' : 'GRANTTAP_GROK_BIN';
    const prior = { GRANTTAP_CONFIG_DIR: process.env.GRANTTAP_CONFIG_DIR,
      GRANTTAP_CODEX_DIR: process.env.GRANTTAP_CODEX_DIR,
      GRANTTAP_CODEX_SESSIONS_DIR: process.env.GRANTTAP_CODEX_SESSIONS_DIR, [binVariable]: process.env[binVariable] };
    process.env.GRANTTAP_CONFIG_DIR = join(root, 'config');
    process.env.GRANTTAP_CODEX_DIR = join(root, 'codex');
    process.env.GRANTTAP_CODEX_SESSIONS_DIR = logs;
    process.env[binVariable] = bin;
    const transfers = localTaskTransfers();
    const row = transferred ? transfers.prepare({ eventId: 'live-first-turn', projectId: 'fixture-project', title: 'Synthetic task',
      sourceSessionId: 'source', workspace, branch: 'fixture', context: 'Synthetic visible context', acceptedAt: 1,
      capsule: { taskId: 'fixture-task', goal: 'Synthetic goal', currentStatus: 'Ready', sourceProvider: provider === 'grok' ? 'codex' : 'grok',
        sourceComputer: 'source', targetProvider: provider, targetComputer: 'target', repository: 'fixture-repo',
        baseSha: 'a'.repeat(40), workingTree: 'clean', filesChanged: [], dependencies: [], resourceClaims: [],
        remainingWork: [], importantDecisions: [], createdAt: 1 } }) : undefined;
    const native: SessionInfo = { sessionId: nativeId, agent: provider, cwd: workspace, state: 'idle',
      startedAt: 1, lastActivityAt: 1, tokensSession: 0, tokensLastTurn: 0 };
    const chat = row ? transfers.catalog([])[0]! : native;
    const sent: Array<{ payload: any; peer?: string }> = [];
    const response = () => sent.find(item => item.payload.type === 'agent.event' && item.payload.kind === 'response');
    const finishRun = async () => {
      await writeFile(release, 'finish');
      for (let n = 0; n < 100 && !response(); n++) await setTimeout(20);
    };
    t.after(async () => {
      try { await finishRun(); }
      finally {
        for (const [key, value] of Object.entries(prior)) {
          if (value == null) delete process.env[key]; else process.env[key] = value;
        }
        await rm(root, { recursive: true, force: true });
      }
    });
    const client = {
      room: 'fixture-room', isConnected: true, setSessionKey: () => {},
      send: async (payload: any, _to?: unknown, options?: { peerPublicKey?: string }) => {
        sent.push({ payload, peer: options?.peerPublicKey });
      },
      sendSession: async (payload: any, _id: string, _to?: unknown, options?: { peerPublicKey?: string }) => {
        sent.push({ payload, peer: options?.peerPublicKey });
      },
    };
    rememberPublishedCatalog(client as never, { type: 'sessions.status', machine: 'Fixture', generatedAt: Date.now(),
      sessions: [chat] });
    const messageId = 'original-first-turn';
    assert.equal(await handleInboundUserMessage(client as never, { type: 'user.message', messageId,
      sessionId: chat.sessionId, text: 'Synthetic continuation', createdAt: Date.now() }, async () => {}, 'phone'), true);
    const receipt = sent.find(item => item.payload.type === 'delivery.receipt' && item.payload.agentActivityAt);
    assert.ok(receipt, 'Observed provider activity must reach the controller before the final answer');
    assert.equal(receipt.payload.messageId, messageId); assert.equal(receipt.payload.sessionId, chat.sessionId);
    assert.equal(receipt.peer, 'phone'); assert.equal(receipt.payload.status, 'accepted');
    if (row) {
      assert.equal(transfers.forEvent('live-first-turn')?.phase, 'starting', 'The provider has not finished its turn');
      assert.ok(transfers.forEvent('live-first-turn')?.nativeSessionId, 'Live native history must already be addressable');
    }
    assert.equal(deliveryReceiptStatus(messageId, { room: client.room, peerPublicKey: 'phone',
      sessionId: chat.sessionId })?.agentActivityAt, receipt.payload.agentActivityAt);
    assert.equal(response(), undefined);
    const publishedChat = row ? transfers.catalog([])[0]! : chat;
    if (provider === 'codex') {
      const live = readTranscriptHistory(publishedChat);
      assert.equal(live?.sessionId, chat.sessionId);
      assert.equal(live?.state, 'working');
      assert.ok(live?.entries.some(entry => entry.text === 'Synthetic observed activity'));
    }
    await finishRun();
    assert.equal(response()?.payload.sessionId, chat.sessionId);
    if (provider === 'codex') {
      const history = readTranscriptHistory(publishedChat);
      assert.equal(history?.state, 'idle');
      assert.ok(history?.entries.some(entry => entry.kind === 'final' && entry.text === 'Synthetic final answer'));
    }
  });
}
