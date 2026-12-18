import type { RelayClient } from '../../../../../packages/core/relay-client';
import type { Payload, SignInRequest, VoiceInboxResult, VoiceSourceManage, VoiceSourceStatus }
  from '../../../../../packages/protocol/schema';
import { loadConfig, machineConfigPath } from '../../config';
import { disconnectSource } from '../cli/plaud';
import { claimDispatch, decide, editDraft, rerouteDrafts, settleDispatch, type VoiceInboxState } from '../store';
import { listCards, pendingCount, toCard } from './cards';
import { connectFromDevice, receiveSignIn } from './connect';
import { routingSettings, type Inbox } from './runtime';

type VoicePayload = Extract<Payload, { type: `voice.${string}` }>;
export type VoiceInboxDeps = { inbox: () => Inbox; clock: () => number; syncNow: () => Promise<unknown>;
  /** Tells the owner's devices which cards changed. */
  changed: (ids: string[]) => void };

let connecting: string | null = null;

/** Only this computer's own paired devices may manage its inbox, as for any computer maintenance. */
function trusted(client: RelayClient, peer: string): boolean {
  const machine = loadConfig(machineConfigPath());
  return machine.role === 'machine' && machine.room === client.room
    && (machine.peerPublicKey === peer || (machine.extraPeerPublicKeys?.includes(peer) ?? false));
}

export function sourceStatus(state: VoiceInboxState, now: number, extra: Partial<VoiceSourceStatus> = {}): VoiceSourceStatus {
  const source = state.source, enabled = source?.enabled === true;
  const status: VoiceSourceStatus['status'] = connecting ? 'connecting' : !source || !source.externalAccountHash
    ? 'not_connected' : !enabled ? 'disabled' : source.health.status;
  return { type: 'voice.source.status', source: 'plaud', status, configured: state.settings !== undefined,
    ...(enabled ? { epoch: source!.epoch } : {}), ...(enabled && source!.health.until ? { until: source!.health.until } : {}),
    ...(source?.lastSuccessAt ? { lastSuccessAt: source.lastSuccessAt } : {}),
    waiting: Math.min(100_000, state.recordings.filter(item => item.state === 'waiting').length),
    pending: Math.min(100_000, pendingCount(state)), createdAt: now, ...extra };
}

async function manage(request: VoiceSourceManage, peer: string, deps: VoiceInboxDeps, send: (value: Payload) => Promise<void>) {
  const { vault, secrets } = deps.inbox();
  const report = (extra: Partial<VoiceSourceStatus> = {}) => send(sourceStatus(vault.read(), deps.clock(),
    { requestId: request.requestId, ...extra }));
  if (request.action === 'connect') {
    if (process.platform !== 'darwin') return report({ message: 'This computer has no Keychain for the PLAUD sign-in.' });
    if (connecting) return report();
    connecting = peer;
    await report();
    let message: string | undefined;
    try {
      const outcome = await connectFromDevice(deps.inbox(), peer, value => send(value as SignInRequest), deps.clock);
      if (outcome === 'other_account') message = 'Another PLAUD account is connected here. Disconnect it first.';
    } catch { message = 'PLAUD was not connected. Try again.'; } finally { connecting = null; }
    await report(message ? { message } : {});
    if (!message) void deps.syncNow().catch(() => {});
    return;
  }
  if (request.action === 'disconnect') {
    secrets.remove();
    vault.update(state => ({ changed: disconnectSource(state), value: null }));
  } else if (request.action === 'pause' || request.action === 'resume') {
    vault.update(state => {
      if (!state.source) return { changed: false, value: null };
      state.source.health = request.action === 'pause' ? { status: 'paused', failures: 0 } : { status: 'ok', failures: 0 };
      return { changed: true, value: null };
    });
  } else if (request.action === 'sync') await deps.syncNow().catch(() => {});
  return report();
}

function result(requestId: string, now: number, fields: Partial<VoiceInboxResult>): VoiceInboxResult {
  return { type: 'voice.inbox.result', requestId, phase: 'completed', cards: [], createdAt: now, ...fields };
}

/** The decide, edit and delivery commands: each answers with the decision and the card as it now stands. */
function command(payload: VoicePayload, peer: string, deps: VoiceInboxDeps): VoiceInboxResult | null {
  const { vault } = deps.inbox(), now = deps.clock();
  if (payload.type !== 'voice.inbox.decide' && payload.type !== 'voice.inbox.edit' && payload.type !== 'voice.inbox.delivery') return null;
  const outcome = vault.update(state => {
    if (payload.type === 'voice.inbox.delivery') {
      const entry = state.outbox.find(item => item.operationId === payload.operationId && item.draftId === payload.draftId);
      if (!entry) return { changed: false, value: null };
      if (entry.status === 'reserved') claimDispatch(state, payload.operationId, now);
      settleDispatch(state, payload.operationId, payload.outcome === 'sent'
        ? { status: 'sent', messageId: payload.messageId ?? payload.operationId }
        : { status: 'failed', code: payload.code ?? 'delivery_failed', retryable: false }, now);
      return { changed: true, value: null };
    }
    const { type: _type, requestId: _request, createdAt: _created, ...rest } = payload;
    const decision = payload.type === 'voice.inbox.decide' ? decide(state, { ...(rest as Omit<typeof payload, 'type' | 'requestId'
      | 'createdAt'>), peer }, now) : editDraft(state, { ...(rest as Omit<typeof payload, 'type' | 'requestId' | 'createdAt'>), peer }, now);
    return { changed: true, value: decision };
  });
  const state = vault.read(), draft = state.drafts.find(item => item.id === payload.draftId);
  deps.changed([payload.draftId]);
  return result(payload.requestId, now, { epoch: state.source?.epoch, cards: draft ? [toCard(draft)] : [],
    ...(outcome ? { decision: outcome.outcome === 'accepted' ? outcome : { outcome: 'conflict', draftId: outcome.draftId,
      revision: outcome.revision, conflict: outcome.conflict } } : {}) });
}

/**
 * The owner's devices asking about this computer's Voice Inbox. `false`: not a Voice Inbox message, or not
 * from a device paired with this computer. Answers go only to the device that asked and are not kept by the relay.
 */
export async function handleVoiceInbox(client: RelayClient, payload: Payload, peer: string | undefined,
  deps: VoiceInboxDeps): Promise<boolean> {
  if (payload.type === 'signin.result') return peer ? receiveSignIn(payload, peer, deps.clock) : false;
  if (!payload.type.startsWith('voice.') || payload.type === 'voice.inbox.result' || payload.type === 'voice.inbox.changed'
    || payload.type === 'voice.source.status' || !peer || !trusted(client, peer)) return false;
  const send = (value: Payload) => client.sendToPeer(value, peer, { reliable: false, urgent: true, ttlMs: 60_000 });
  const request = payload as VoicePayload & { requestId: string };
  const failed = () => send(result(request.requestId, deps.clock(), { phase: 'failed',
    message: 'The Voice Inbox on this computer cannot be read.' })).catch(() => {});
  if (request.type === 'voice.source.manage') { void manage(request, peer, deps, send).catch(failed); return true; }
  try { return await answer(request, peer, deps, send); } catch { await failed(); return true; }
}

async function answer(request: VoicePayload, peer: string, deps: VoiceInboxDeps, send: (value: Payload) => Promise<void>) {
  const { vault } = deps.inbox(), now = deps.clock();
  if (request.type === 'voice.inbox.settings') {
    // Cards read before these settings arrived, as on the first pass after connecting, are routed by them now.
    const rerouted = vault.update(state => {
      state.settings = request.settings;
      return { changed: true, value: rerouteDrafts(state, routingSettings(request.settings).routing, now) };
    });
    await send(sourceStatus(vault.read(), now, { requestId: request.requestId }));
    if (rerouted.length > 0) deps.changed(rerouted.slice(0, 200));
    return true;
  }
  if (request.type === 'voice.inbox.list' || request.type === 'voice.inbox.detail') {
    const state = vault.read();
    const page = request.type === 'voice.inbox.list'
      ? listCards(state, { ...(request.includeSettled ? { includeSettled: true } : {}), ...(request.cursor ? { cursor: request.cursor } : {}),
        ...(request.since === undefined ? {} : { since: request.since }), ...(request.limit ? { limit: request.limit } : {}) }, now)
      : { cards: state.drafts.filter(item => item.id === request.draftId).map(toCard) };
    await send(result(request.requestId, now, { ...(state.source?.enabled ? { epoch: state.source.epoch } : {}), ...page,
      ...(state.source ? {} : { phase: 'unavailable', message: 'PLAUD is not connected on this computer.' }) }));
    return true;
  }
  const answer = command(request, peer, deps);
  if (answer) await send(answer);
  return answer !== null;
}
