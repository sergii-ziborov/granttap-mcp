import { randomUUID } from 'node:crypto';
import type { TaskDispatch } from '../../../../../packages/protocol/schema';
import { TaskDispatchInbox, type StoredTaskDispatch } from '../index';
import { queuedBehind } from './queue-depth';
import { CREATION_ORDER, type QueueOrderView, type TaskQueueOrder } from '../order/store';
import { byPlace } from '../order/reorder';
import type { TaskAdmissionRefusalCode } from '../../mesh/tasks/create-task';
import { AWAY_LOOKUP_MS, RelayLookups, START_LOOKUP_MS, WAITING_LOOKUP_MS } from './relay-lookups';

export interface TaskJobRemote {
  /** The relay state of a job; only its ID is read, so a job this computer never held can be asked about. */
  get(job: Pick<TaskDispatch, 'jobId'>): Promise<string>;
  claim(job: TaskDispatch, claimId: string): Promise<boolean>;
  finish(job: TaskDispatch, state: 'completed' | 'failed', code?: string, claimId?: string): Promise<void>;
}
export type WorkerOptions = {
  inbox: TaskDispatchInbox; remote: TaskJobRemote;
  onTerminal?: (job: TaskDispatch) => void;
  onError?: (error: unknown) => void;
  /** No phone is on the screen: a waiting job is asked about on the relay less often still. */
  away?: () => boolean;
  connected: () => boolean; authorized: (peer: string) => boolean;
  conversationKey?: (job: TaskDispatch, peer: string) => string;
  /** A code refuses the job before it starts. `stagedAt` is when it first reached this computer. */
  validationCode?: (job: TaskDispatch, peer: string, stagedAt: number) => string | undefined;
  ready: (job: TaskDispatch, peer: string) => boolean;
  /**
   * True while a usage limit holds this queued job (`limit-queue-hold`). It stays here and on the relay,
   * neither started nor refused, is looked up on the relay only now and then, and leaves its chat's turn
   * to the chat's limit continuation.
   */
  limitHeld?: (job: TaskDispatch, peer: string) => boolean;
  /**
   * `queued` counts the phone messages that reach the same chat after this one. It reads the queue
   * when called, so the count is the one at the moment the prompt is written.
   */
  deliver: (job: TaskDispatch, beforeStart: () => Promise<void>, peer: string,
    queued: () => number) => Promise<'accepted' | 'rejected' | TaskAdmissionRefusalCode>;
  /**
   * True for a job no relay holds (`../direct`). Nobody cancels its refusal there, so a refused one leaves the
   * queue once the phone is told, and the chat's next message goes on. One scheduled for later does not take
   * its chat's turn: the relay used to keep it back until its time.
   */
  local?: (job: TaskDispatch) => boolean;
  /** The places the person gave queued jobs from the phone (`../order`). Without it, creation order. */
  order?: TaskQueueOrder;
};
class DeferredLaunch extends Error {}
const REFUSED_LOOKUP_MS = 10 * 60_000;
/** Phases of a job that has not started; a limit holds only these. */
const WAITING = new Set(['staged', 'claimed']);

/** Server acceptance follows local fsync. Native submission is never replayed on a lease timer. */
export class TaskDispatchWorker {
  private readonly active = new Map<string, Promise<void>>();
  private readonly conversations = new Set<string>();
  private readonly lookups = new RelayLookups();
  constructor(private readonly options: WorkerOptions) {}

  async tick(now = Date.now()): Promise<void> {
    if (!this.options.connected()) return;
    const launched: Promise<void>[] = [];
    const order = this.options.order?.read() ?? CREATION_ORDER;
    const records = this.options.inbox.pendingRecords().sort(byPlace(order));
    this.lookups.keep(new Set(records.map(record => record.job.jobId)));
    const keyOf = (record: StoredTaskDispatch) => this.key(record.job, record.peerPublicKey);
    // A refusal is final for its message. It keeps holding the follow-ups that were already queued behind
    // it until the person cancels it; it used to hold every later message of the chat as well, for days.
    const refusedAt = new Map<string, number>(), resting = new Set<string>();
    for (const record of records) {
      if (record.phase !== 'rejected') continue;
      const key = keyOf(record);
      refusedAt.set(key, Math.max(refusedAt.get(key) ?? -Infinity, record.updatedAt));
      if (!this.active.has(record.job.jobId)) launched.push(this.settleWaiting(record, now));
    }
    for (const record of records) {
      if (['completed', 'cancelled', 'rejected'].includes(record.phase) || this.active.has(record.job.jobId)) continue;
      const key = keyOf(record);
      // Staged before the refusal: a follow-up written for the message that failed. Staged after it: the
      // person saw the failure and sent this anyway. One its own task already refuses (a follow-up whose
      // new task never started) is not held: it goes on to its own refusal instead of waiting for a cancel.
      if (record.stagedAt <= (refusedAt.get(key) ?? -Infinity)
        && !this.options.validationCode?.(record.job, record.peerPublicKey, record.stagedAt)) continue;
      // Held by the chat's usage limit: its turn stays free for the continuation that goes first.
      if (WAITING.has(record.phase) && this.options.limitHeld?.(record.job, record.peerPublicKey)) {
        launched.push(this.settleWaiting(record, now)); continue;
      }
      if (this.conversations.has(key) || resting.has(key)) continue;
      if (record.job.notBefore > Date.now() && this.options.local?.(record.job)) continue;
      // One that keeps failing on the relay rests, and keeps its chat's turn so the order holds.
      if (this.lookups.resting(record.job.jobId, now)) { resting.add(key); continue; }
      this.conversations.add(key);
      const work = this.process(record, order, now).catch(error => {
        this.lookups.failed(record.job.jobId, now); this.options.onError?.(error);
      }).finally(() => {
        this.active.delete(record.job.jobId); this.conversations.delete(key);
      });
      this.active.set(record.job.jobId, work); launched.push(work);
    }
    await Promise.all(launched);
  }

  private key(job: TaskDispatch, peer: string): string {
    return this.options.conversationKey?.(job, peer) ?? job.sessionId ?? `new:${job.operation.agent ?? 'codex'}`;
  }

  /**
   * `order` is the reading this pass sorted by and takes the job's text from; the job starts only while
   * that reading is still current, so it is handed over with the text the person last gave it.
   */
  private async process(record: StoredTaskDispatch, order: QueueOrderView, now: number): Promise<void> {
    const { inbox, remote } = this.options, { job } = record;
    let claimId = record.claimId;
    if (record.phase === 'delivered' || record.phase === 'failed') return this.finish(record);
    if (record.phase === 'running') {
      if (attemptOwnerAlive(record)) return;
      inbox.transition(job.jobId, 'uncertain', { code: 'confirmation_required' });
      await remote.finish(job, 'failed', 'confirmation_required', claimId);
      this.refused(job);
      this.options.onTerminal?.(job); return;
    }
    if (record.phase === 'uncertain') {
      await remote.finish(job, 'failed', 'confirmation_required', claimId);
      this.refused(job);
      this.options.onTerminal?.(job); return;
    }
    if (!await this.stillQueued(record, this.options.away?.() ? AWAY_LOOKUP_MS : WAITING_LOOKUP_MS, now)) return;
    if (job.notBefore > Date.now()) return;
    if (!this.options.authorized(record.peerPublicKey)) return this.reject(record, 'policy_denied', now);
    const validation = this.options.validationCode?.(job, record.peerPublicKey, record.stagedAt);
    if (validation) return this.reject(record, validation, now);
    if (!this.options.ready(job, record.peerPublicKey)) return;
    if (!await this.stillQueued(record, START_LOOKUP_MS, now)) return;
    let started = false;
    try {
      const outcome = await this.options.deliver(order.edited(job), async () => {
        if (!this.options.authorized(record.peerPublicKey)) throw new DeferredLaunch();
        inbox.ensureDurable(job.jobId);
        claimId = this.takeTurn(job.jobId, order.revision);
        if (!claimId) throw new DeferredLaunch();
        if (!await remote.claim(job, claimId)) { this.lookups.failed(job.jobId, now); throw new DeferredLaunch(); }
        if (record.phase === 'staged' && !inbox.transition(job.jobId, 'claimed')) throw new DeferredLaunch();
        if (!inbox.transition(job.jobId, 'running', { nativeAttemptId: `${process.pid}:${randomUUID()}` })) {
          throw new DeferredLaunch();
        }
        started = true;
      }, record.peerPublicKey, () => queuedBehind(inbox.pendingRecords(), record, (next, peer) => this.key(next, peer)));
      const code = outcome === 'rejected' ? 'delivery_failed' : outcome;
      if (!started) {
        if (code !== 'accepted') await this.reject(record, code, now);
        return;
      }
      inbox.transition(job.jobId, code === 'accepted' ? 'delivered' : 'failed',
        code === 'accepted' ? {} : { code });
    } catch (error) {
      if (error instanceof DeferredLaunch) return;
      if (!started) throw error;
      inbox.transition(job.jobId, 'uncertain', { code: 'confirmation_required' });
      await remote.finish(job, 'failed', 'confirmation_required', claimId);
      this.refused(job);
      this.options.onTerminal?.(job); return;
    }
    await this.finish(inbox.get(job.jobId));
  }

  /** Keep a terminal answer even if saving it fails. An expired offer can never authorize a launch. */
  private cancelled(job: TaskDispatch, now: number, state?: string): boolean {
    const id = job.jobId;
    if (state === 'expired' || state === 'cancelled' || job.expiresAt <= Math.max(now, Date.now())) {
      this.lookups.cancelled.add(id);
    }
    if (!this.lookups.cancelled.has(id)) return false;
    if (this.options.inbox.transition(id, 'cancelled')) this.options.inbox.retire(id);
    return true;
  }

  /** Asks the relay when its last answer is older than `everyMs`; false once the job ended there and left this queue. */
  private async stillQueued(record: StoredTaskDispatch, everyMs: number, now: number): Promise<boolean> {
    const { inbox, remote } = this.options, id = record.job.jobId;
    if (this.cancelled(record.job, now)) return false;
    if (!this.lookups.due(id, everyMs, now)) return true;
    const state = await remote.get(record.job);
    this.lookups.asked(id, now);
    if (this.cancelled(record.job, now, state)) return false;
    if (state !== 'completed' && state !== 'failed') return true;
    // A server terminal state cannot authorize a new native invocation.
    inbox.transition(id, 'failed', { code: 'already_finished' });
    inbox.transition(id, 'completed'); inbox.retire(id);
    return false;
  }

  /**
   * The attempt is recorded under the order's lock, so a reorder from the phone either finds this job
   * started or comes first; then the job waits for the next pass, which sorts the queue again.
   */
  private takeTurn(id: string, revision: number): string | undefined {
    const reserve = () => this.options.inbox.reserveClaim(id);
    return this.options.order ? this.options.order.takeTurn(revision, reserve) : reserve();
  }

  /**
   * A refused job, or one a limit holds, leaves once the relay cancelled or expired it. Asking every two
   * seconds was only load; a held job is asked again before it starts.
   */
  private async settleWaiting(record: StoredTaskDispatch, now: number): Promise<void> {
    const { remote } = this.options, id = record.job.jobId;
    if (!this.lookups.due(id, REFUSED_LOOKUP_MS, now)) return;
    this.lookups.asked(id, now);
    const work = (async () => {
      if (this.cancelled(record.job, now)) return;
      this.cancelled(record.job, now, await remote.get(record.job));
    })().catch(error => { this.options.onError?.(error); }).finally(() => { this.active.delete(id); });
    this.active.set(id, work);
    await work;
  }

  private async reject(record: StoredTaskDispatch, code: string, now: number): Promise<void> {
    const claimId = this.options.inbox.reserveClaim(record.job.jobId);
    if (!await this.options.remote.claim(record.job, claimId)) { this.lookups.failed(record.job.jobId, now); return; }
    if (record.phase === 'staged' && !this.options.inbox.transition(record.job.jobId, 'claimed')) return;
    this.options.inbox.transition(record.job.jobId, 'failed', { code });
    await this.finish({ ...record, phase: 'failed', code, claimId });
  }

  private refused(job: TaskDispatch): void {
    const { inbox } = this.options;
    inbox.transition(job.jobId, 'rejected');
    if (this.options.local?.(job) && inbox.transition(job.jobId, 'cancelled')) inbox.retire(job.jobId);
  }

  private async finish(record: StoredTaskDispatch): Promise<void> {
    await this.options.remote.finish(record.job, record.phase === 'delivered' ? 'completed' : 'failed', record.code, record.claimId);
    if (record.phase !== 'delivered') this.refused(record.job);
    else if (this.options.inbox.transition(record.job.jobId, 'completed')) this.options.inbox.retire(record.job.jobId);
    this.options.onTerminal?.(record.job);
  }
}

function attemptOwnerAlive(record: StoredTaskDispatch): boolean {
  const pid = Number(record.nativeAttemptId?.split(':')[0]);
  if (!Number.isSafeInteger(pid) || pid < 1 || Date.now() - record.updatedAt > 15 * 60_000) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
