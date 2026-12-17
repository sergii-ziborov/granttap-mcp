import type { RecordingMaterial } from '../material';

/**
 * What Voice Inbox needs from any recording source: a newest-first list and the material of one
 * recording. The PLAUD adapter maps its real MCP tools onto this only after the contract probe has
 * shown their actual shapes; nothing here assumes a PLAUD field name.
 */
export type ListedRecording = { id: string; createdAt: number | null };
export type RecordingPage = { items: ListedRecording[]; next: string | null };

export type MaterialRead =
  | { status: 'ready'; material: RecordingMaterial }
  /** Transcription or summary not finished yet. Never a reason to ask the source to generate again. */
  | { status: 'pending' }
  | { status: 'unavailable'; reason: 'no_minutes' | 'no_permission' | 'deleted' | 'unsupported' };

export type SourceErrorKind = 'auth' | 'forbidden' | 'rate_limited' | 'server' | 'network';

/** A source failure by kind only: never the response body, a token or a recording name. */
export class SourceError extends Error {
  constructor(readonly kind: SourceErrorKind, readonly retryAfterMs?: number) {
    super(`recording source: ${kind}`);
  }
}

export interface RecordingSource {
  /** One page, newest first; `cursor` is the previous page's `next`, null for the newest page. */
  list(cursor: string | null, signal: AbortSignal): Promise<RecordingPage>;
  material(id: string, signal: AbortSignal): Promise<MaterialRead>;
}
