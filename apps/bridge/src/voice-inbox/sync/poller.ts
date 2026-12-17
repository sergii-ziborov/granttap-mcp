import { createHmac } from 'node:crypto';
import { prepareRecording, type VoiceInboxSettings } from '..';
import { DEFAULT_START_PHRASES, openingVerdict } from '../extraction/opening';
import { fold } from '../extraction/text';
import type { RecordingMaterial } from '../material';
import type { ListedRecording, MaterialRead, RecordingSource } from '../source/types';
import { ingestDrafts, VaultError, type Recording, type Source, type Vault, type VoiceInboxState } from '../store';
import { failedHealth, MATERIAL_PATIENCE_MS, materialRetry } from './backoff';

export type SyncDeps = {
  source: RecordingSource; vault: Vault; settings: () => VoiceInboxSettings; clock: () => number;
  random?: () => number;
  /** Pages one pass may read; the rest is read on the next pass. */
  maxPages?: number;
  /** Recordings whose material one pass may read. */
  maxMaterials?: number;
};
export type SyncStatus = 'idle' | 'blocked' | 'baseline' | 'synced' | 'waiting';
export type SyncResult = { status: SyncStatus; discovered: number; read: number };

/** Recently read or passed-over recordings are read again for edits for this long, at most this often. */
const RECHECK_WINDOW_MS = 6 * 3_600_000, RECHECK_EVERY_MS = 30 * 60_000;

function hash(source: Source, text: string | null): string | null {
  return text === null ? null : createHmac('sha256', `${source.id}:${source.epoch}`).update(fold(text).text).digest('hex');
}
const transcriptText = (material: RecordingMaterial) =>
  material.transcript ? material.transcript.map(item => `${item.speaker ?? ''}:${item.text}`).join('\n') : null;

/** Pages newest first until a page holds nothing new, so equal dates or late arrivals on a later page are not lost. */
async function discover(deps: SyncDeps, known: Set<string>, signal: AbortSignal): Promise<ListedRecording[]> {
  const found: ListedRecording[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < (deps.maxPages ?? 50); page += 1) {
    const listed = await deps.source.list(cursor, signal);
    const fresh = listed.items.filter(item => !known.has(item.id) && !found.some(seen => seen.id === item.id));
    found.push(...fresh);
    if (known.size > 0 && fresh.length === 0) break;
    if (listed.next === null) break;
    cursor = listed.next;
  }
  return found;
}

function record(item: ListedRecording, baselineAt: number, now: number): Recording {
  const outside = item.createdAt === null || item.createdAt < baselineAt;
  return { fileId: item.id, observedAt: now, createdAt: item.createdAt, state: outside ? 'review_only' : 'waiting',
    attempts: 0, retryAt: null, readAt: null, noteHash: null, transcriptHash: null, mode: null,
    ...(outside ? { reason: item.createdAt === null ? 'unknown_date' : 'before_connection' } : {}) };
}

function due(recording: Recording, now: number): boolean {
  if (recording.state === 'waiting') return (recording.retryAt ?? 0) <= now;
  return (recording.state === 'read' || recording.state === 'skipped') && recording.readAt !== null
    && now - recording.readAt < RECHECK_WINDOW_MS && now - Math.max(recording.readAt, recording.retryAt ?? 0) >= RECHECK_EVERY_MS;
}

/**
 * The material of a recording that opens with a start phrase. A recording not read yet is first checked
 * by its opening alone, so a meeting without the phrase is never read further.
 */
async function fetchMaterial(deps: SyncDeps, recording: Recording, signal: AbortSignal): Promise<MaterialRead | { status: 'skipped' }> {
  const phrases = deps.settings().startPhrases ?? DEFAULT_START_PHRASES;
  if (phrases.length > 0 && recording.state !== 'read') {
    const opening = await deps.source.opening(recording.fileId, signal);
    if (opening.status !== 'ready') return opening;
    const verdict = openingVerdict(opening.segments, opening.complete, phrases);
    if (verdict !== 'found') return { status: verdict === 'absent' ? 'skipped' : 'pending' };
  }
  return deps.source.material(recording.fileId, signal);
}

async function readMaterials(deps: SyncDeps, state: VoiceInboxState, signal: AbortSignal): Promise<number> {
  const now = deps.clock();
  const queue = state.recordings.filter(recording => due(recording, now)).slice(0, deps.maxMaterials ?? 5);
  let read = 0;
  for (const listed of queue) {
    const answer = await fetchMaterial(deps, listed, signal);
    deps.vault.update(current => {
      const recording = current.recordings.find(item => item.fileId === listed.fileId)!, source = current.source!;
      if (answer.status === 'pending') {
        const stalled = now - recording.observedAt >= MATERIAL_PATIENCE_MS && recording.state === 'waiting';
        Object.assign(recording, { attempts: recording.attempts + 1, retryAt: now + materialRetry(recording.attempts + 1),
          ...(stalled ? { state: 'stalled', reason: 'material_late' } : {}) });
      } else if (answer.status === 'skipped') {
        Object.assign(recording, { state: 'skipped', reason: 'no_start_phrase', readAt: recording.readAt ?? now, retryAt: now });
      } else if (answer.status === 'unavailable') {
        Object.assign(recording, { state: 'failed', reason: answer.reason, retryAt: null });
      } else {
        const noteHash = hash(source, answer.material.note), transcriptHash = hash(source, transcriptText(answer.material));
        const unchanged = recording.state === 'read' && noteHash === recording.noteHash && transcriptHash === recording.transcriptHash;
        if (!unchanged) {
          const prepared = prepareRecording(answer.material, deps.settings());
          ingestDrafts(current, { fileId: recording.fileId, fold: prepared.fold, now });
          Object.assign(recording, { state: 'read', readAt: now, noteHash, transcriptHash, mode: prepared.reading.mode });
          delete recording.reason;
          read += 1;
        }
        recording.retryAt = now;
      }
      return { changed: true, value: 0 };
    });
  }
  return read;
}

async function run(deps: SyncDeps, signal: AbortSignal): Promise<SyncResult> {
  const random = deps.random ?? Math.random;
  let state: VoiceInboxState;
  try { state = deps.vault.read(); } catch (error) { if (error instanceof VaultError) return { status: 'blocked', discovered: 0, read: 0 }; throw error; }
  const source = state.source, now = deps.clock();
  if (!source?.enabled || ['reconnect', 'forbidden', 'paused'].includes(source.health.status)) return { status: 'idle', discovered: 0, read: 0 };
  if (source.health.status === 'backoff' && (source.health.until ?? 0) > now) return { status: 'waiting', discovered: 0, read: 0 };
  try {
    const known = new Set([...(source.baseline?.ids ?? []), ...state.recordings.map(item => item.fileId)]);
    const found = await discover(deps, known, signal);
    deps.vault.update(current => {
      const live = current.source!;
      if (!live.baseline) live.baseline = { at: now, ids: found.map(item => item.id) };
      else current.recordings.unshift(...found.map(item => record(item, live.baseline!.at, now)));
      Object.assign(live, { lastSuccessAt: now, health: { status: 'ok', failures: 0 } });
      return { changed: true, value: 0 };
    });
    if (!source.baseline) return { status: 'baseline', discovered: 0, read: 0 };
    const read = await readMaterials(deps, deps.vault.read(), signal);
    return { status: 'synced', discovered: found.length, read };
  } catch (error) {
    if (signal.aborted) return { status: 'idle', discovered: 0, read: 0 };
    deps.vault.update(current => { current.source!.health = failedHealth(current.source!, error, now, random); return { changed: true, value: 0 }; });
    return { status: 'waiting', discovered: 0, read: 0 };
  }
}

/**
 * One importer's sync. A pass already running is shared (Sync now joins it), so two passes never overlap;
 * `stop` aborts the one in flight.
 */
export function createSync(deps: SyncDeps): { pass(): Promise<SyncResult>; stop(): void } {
  let running: Promise<SyncResult> | null = null;
  const controller = new AbortController();
  return {
    pass() {
      running ??= run(deps, controller.signal).finally(() => { running = null; });
      return running;
    },
    stop() { controller.abort(); },
  };
}
