import type { RelayClient } from '../../../../../packages/core/relay-client';
import type { Payload } from '../../../../../packages/protocol/schema';
import { plaudToolCall } from '../source/plaud/connection';
import { plaudSource } from '../source/plaud/importer';
import { rerouteDrafts } from '../store';
import { createSync, startVoiceInbox, type SyncResult } from '../sync';
import { handleVoiceInbox, type VoiceInboxDeps } from './handlers';
import { localInbox, routingSettings, type Inbox } from './runtime';

export { handleVoiceInbox, sourceStatus, type VoiceInboxDeps } from './handlers';
export { listCards, pendingCount, toCard } from './cards';
export { connectFromDevice, deviceOpener, finishConnect, receiveSignIn } from './connect';
export { localInbox, routingSettings, type Inbox } from './runtime';

const IDLE: SyncResult = { status: 'idle', discovered: 0, read: 0 };

let importer = { value: false, at: 0 };
let active: ((payload: Payload, peer: string | undefined) => Promise<boolean>) | null = null;

/** Whether a source is connected on this computer, so it is the owner's Voice Inbox; read at most once a minute. */
export function voiceInboxImporter(inbox: () => Inbox = localInbox, now = Date.now()): boolean {
  if (process.platform !== 'darwin') return false;
  if (now - importer.at < 60_000) return importer.value;
  let value = false;
  try { value = inbox().vault.read().source?.enabled === true; } catch { /* unreadable: not an inbox until fixed */ }
  importer = { value, at: now };
  return value;
}

/** A phone message for the Voice Inbox of the monitor running here; `false` when none runs or it is not one. */
export function voiceInboxMessage(payload: Payload, peer: string | undefined): Promise<boolean> {
  if (!active || !(payload.type.startsWith('voice.') || payload.type === 'signin.result')) return Promise.resolve(false);
  return active(payload, peer);
}

const fingerprint = (inbox: Inbox) => new Map(inbox.vault.read().drafts.map(draft => [draft.id, draft.updatedAt]));

/**
 * Open cards follow the routing settings the owner's device sent and this version's routing rules, so a card
 * routed before either changed catches up. Nothing is routed before a device sent its settings.
 */
export function routeAgain(inbox: Inbox, now: number): string[] {
  return inbox.vault.update(state => {
    const ids = state.settings ? rerouteDrafts(state, routingSettings(state.settings).routing, now) : [];
    return { changed: ids.length > 0, value: ids };
  });
}

/**
 * One pass with a fresh PLAUD connection, shared by the timer and Sync now. Cards it changed are announced
 * to the owner's devices by id only.
 */
export function voiceInboxPass(inbox: () => Inbox, changed: (ids: string[]) => void, clock: () => number = Date.now)
  : { pass(): Promise<SyncResult>; stop(): void } {
  let running: Promise<SyncResult> | null = null;
  const controller = new AbortController();
  const once = async (): Promise<SyncResult> => {
    if (process.platform !== 'darwin') return IDLE;
    const current = inbox();
    const state = current.vault.read();
    if (!state.source?.enabled || current.secrets.read() === null) return IDLE;
    const before = fingerprint(current);
    routeAgain(current, clock());
    const tools = plaudToolCall(current.secrets);
    try {
      const sync = createSync({ source: plaudSource(tools.call, { clock }), vault: current.vault, clock,
        settings: () => routingSettings(current.vault.read().settings) });
      controller.signal.addEventListener('abort', () => sync.stop(), { once: true });
      return await sync.pass();
    } finally {
      await tools.close().catch(() => {});
      const ids = [...fingerprint(current)].filter(([id, at]) => before.get(id) !== at).map(([id]) => id);
      if (ids.length > 0) changed(ids.slice(0, 200));
    }
  };
  return {
    pass() { running ??= once().finally(() => { running = null; }); return running; },
    stop() { controller.abort(); },
  };
}

/**
 * Voice Inbox in the persistent monitor while it leads phone routing: a pass about every minute when a
 * source is connected here, and the answers to the owner's devices. Session MCP servers never run it.
 */
export function startVoiceInboxService(input: { client: RelayClient; isLeader: () => boolean; inbox?: () => Inbox;
  clock?: () => number }): { stop(): void; handle(payload: Payload, peer: string | undefined): Promise<boolean> } {
  const inbox = input.inbox ?? localInbox, clock = input.clock ?? Date.now;
  const changed = (ids: string[]) => {
    void input.client.send({ type: 'voice.inbox.changed', epoch: inbox().vault.read().source?.epoch ?? 'none',
      changedIds: ids, createdAt: clock() }, 'phone', { ttlMs: 10 * 60_000, reliable: false }).catch(() => {});
  };
  const sync = voiceInboxPass(inbox, changed, clock);
  const schedule = startVoiceInbox({ sync, isLeader: input.isLeader });
  const deps: VoiceInboxDeps = { inbox, clock, syncNow: () => schedule.syncNow(), changed };
  const handle = (payload: Payload, peer: string | undefined) => handleVoiceInbox(input.client, payload, peer, deps)
    .finally(() => { importer = { value: importer.value, at: 0 }; });
  active = handle;
  return { stop: () => { schedule.stop(); if (active === handle) active = null; }, handle };
}
