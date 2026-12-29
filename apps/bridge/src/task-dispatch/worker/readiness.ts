import type { SessionInfo, TaskDispatch } from '../../../../../packages/protocol/schema';
import { observeSessionExecution } from '../../session-catalog/observed-state';

/** A known native tail can release a queued turn before the next full discovery. */
export function dispatchSessionObservation(session: SessionInfo | undefined, generatedAt?: number) {
  const fresh = session && observeSessionExecution(session);
  return { session: fresh?.session ?? session, generatedAt: fresh ? Date.now() : generatedAt,
    nativeState: fresh?.session.state };
}

/** Each new task runs under its own operation, so a long run cannot hold back the next one. */
export function newTaskOperationKey(operation: TaskDispatch['operation']): string | undefined {
  if (operation.type === 'project.task.create') return operation.operationId;
  return operation.type === 'user.message' ? operation.messageId : undefined;
}

/** Manual release bypasses busy state only. Pause, native admission and policy still win. */
export function taskDispatchReady(job: TaskDispatch, observation: {
  session?: SessionInfo; generatedAt?: number; inFlight: boolean; paused: boolean;
  nativeState?: SessionInfo['state'];
  /** The Codex app holds this Codex chat as its writer (`codex-desktop/writer-lock`). */
  heldElsewhere?: boolean;
  /** The chat's running process takes the message itself: only background work is left, or it was sent with Send now. */
  takesMessage?: boolean;
}, now = Date.now()): boolean {
  if (observation.takesMessage && !observation.paused) return true;
  if (observation.inFlight || observation.paused) return false;
  // Grok resume cannot enter a turn owned by its native client, nor Codex resume a chat the Codex app holds.
  // Keep the same durable job pending instead of claiming it and returning a retry error.
  if (observation.session?.agent === 'grok'
      && (observation.nativeState ?? observation.session.state) !== 'idle') return false;
  if (observation.heldElsewhere) return false;
  if (!job.sessionId || job.deliveryMode === 'immediate') return true;
  const age = now - (observation.generatedAt ?? 0);
  if (age < 0 || age > 60_000 || observation.generatedAt === undefined) return false;
  // A fresh catalog missing the chat proceeds to normal delivery validation,
  // which returns a definite rejection rather than keeping a lost task forever.
  return !observation.session || observation.session.state === 'idle';
}

/** The catalog loop runs every 30 s; a waiting queued message should not. */
export const QUEUED_CATALOG_REFRESH_MS = 10_000;

/** One rate-limited catalog refresh lets a queued job see its chat go idle sooner. */
export function queuedCatalogRefreshDue(job: TaskDispatch, observation: {
  generatedAt?: number; inFlight: boolean; paused: boolean;
  session?: SessionInfo;
}, lastRefreshAt: number, now = Date.now()): boolean {
  if (!job.sessionId || job.deliveryMode === 'immediate' && observation.session?.agent !== 'grok'
      || observation.inFlight || observation.paused) return false;
  return now - (observation.generatedAt ?? 0) >= QUEUED_CATALOG_REFRESH_MS
    && now - lastRefreshAt >= QUEUED_CATALOG_REFRESH_MS;
}
