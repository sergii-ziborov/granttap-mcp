import { join } from 'node:path';
import { configDir, machineConfigPath } from '../../config/runtime/paths';
import { loadConfig } from '../../config/access/pairing';
import { applyNetworkRoute } from '../../device-network/settings';
import { admittedRoomFetch } from '../../managed-admission';
import { createHash, randomBytes } from 'node:crypto';
import type { PeerConfig } from '../../../../../packages/core/relay-client';
import { sealEnvelope } from '../../../../../packages/core/relay-client';
import { requestTaskJob, type TaskJobReceipt } from '../../../../../packages/core/task-job-http';
import { TaskDispatch, UserMessage } from '../../../../../packages/protocol/schema';
import { digest } from '../journal';
import { NativeQueueScope, NativeTaskQueueStore } from './store';
export type { NativeQueueScope } from './store';

/** Authenticated same-user IPC creates self-addressed jobs without adding a controller pairing. */
export class NativeTaskQueueSender {
  private readonly store: NativeTaskQueueStore;
  private replaying = false;
  private readonly transport: typeof fetch;
  /** Native commands run outside the monitor. Resolve the same active endpoint before touching its queue. */
  static local(): NativeTaskQueueSender {
    const pairing = loadConfig(machineConfigPath());
    return new NativeTaskQueueSender({ root: join(configDir(), 'native-task-queue'),
      config: applyNetworkRoute(pairing), pairingRelayUrl: pairing.relayUrl });
  }

  constructor(private readonly options: { root: string; config: PeerConfig; pairingRelayUrl?: string; request?: typeof fetch }) {
    this.store = new NativeTaskQueueStore(options.root, options.config, options.pairingRelayUrl);
    this.transport = admittedRoomFetch(options.config, options.request);
  }

  async submit(scope: NativeQueueScope, operation: UserMessage, notBefore: number, createdAt: number,
    deliveryMode?: TaskDispatch['deliveryMode']): Promise<TaskJobReceipt> {
    scope = NativeQueueScope.parse(scope); operation = UserMessage.parse(operation);
    if (!operation.messageId || operation.sessionId !== scope.sessionId || operation.projectId !== scope.projectId
      || operation.agent !== scope.provider) throw new Error('Queued Task scope mismatch.');
    const expiresAt = Math.min(createdAt + 30 * 86_400_000, notBefore + 7 * 86_400_000);
    const header = { id: operation.messageId, scope, createdAt, notBefore, expiresAt,
      intent: digest({ scope, operation, notBefore, createdAt, deliveryMode }) };
    this.store.stage(header, () => this.encrypt(scope, operation, notBefore, createdAt, expiresAt, deliveryMode));
    return this.store.uploaded(header.id) ? this.status(scope, header.id) : this.upload(header.id);
  }

  async status(scope: NativeQueueScope, id: string): Promise<TaskJobReceipt> {
    const receipt = await this.lookup(scope, id);
    if (!receipt) throw new Error('Relay queue status is unavailable.');
    return receipt;
  }

  /** What the relay holds under an id this computer queued; `null` when it holds nothing under it. */
  async lookup(scope: NativeQueueScope, id: string): Promise<TaskJobReceipt | null> {
    this.store.header(id, scope);
    const receipt = await requestTaskJob(this.options.config, { id, method: 'GET' }, this.transport);
    if (receipt) this.retireIfTerminal(receipt);
    return receipt;
  }

  /** Positive durable admission, independent of an ambiguous HTTP response; never inferred provider usage. */
  hasStaged(scope: NativeQueueScope, operation: UserMessage, notBefore: number, createdAt: number,
    deliveryMode?: TaskDispatch['deliveryMode']): boolean {
    try {
      scope = NativeQueueScope.parse(scope); operation = UserMessage.parse(operation);
      if (!operation.messageId) return false;
      const header = this.store.header(operation.messageId, scope);
      return header.intent === digest({ scope, operation, notBefore, createdAt, deliveryMode });
    } catch { return false; }
  }

  async cancel(scope: NativeQueueScope, id: string): Promise<TaskJobReceipt> {
    this.store.header(id, scope);
    if (!this.store.uploaded(id)) {
      const uploaded = await this.upload(id);
      if (['accepted', 'completed', 'cancelled', 'expired'].includes(uploaded.state)) return uploaded;
    }
    // Cancellation is atomic on the relay. A slow preflight GET must not hold
    // an explicit Delete or manual release behind a metadata timeout.
    const receipt = await requestTaskJob(this.options.config, { id, method: 'DELETE' }, this.transport);
    // A receiver can claim after the caller's observation. Read that race
    // outcome without creating another native operation.
    if (!receipt) return this.status(scope, id);
    this.retireIfTerminal(receipt);
    return receipt;
  }

  async retryPending(): Promise<void> {
    if (this.replaying) return;
    this.replaying = true;
    try {
      for (const id of this.store.pending()) {
        try { await this.upload(id); } catch { break; }
      }
    } finally { this.replaying = false; }
  }

  confirmReceiverOutcome(job: TaskDispatch): void {
    if (job.origin !== 'computer') return;
    try {
      const header = this.store.header(job.jobId);
      if (header.scope.sessionId === job.sessionId && header.scope.projectId === job.operation.projectId) {
        this.store.confirm(job.jobId);
        this.store.retire(job.jobId);
      }
    } catch { /* An externally created self-addressed job has no local sender body. */ }
  }

  private async upload(id: string): Promise<TaskJobReceipt> {
    const record = this.store.record(id);
    const receipt = await requestTaskJob(this.options.config, { id, method: 'PUT', body: record.body }, this.transport);
    if (!receipt) throw new Error('Relay has not confirmed the queued task.');
    this.store.confirm(id); this.retireIfTerminal(receipt);
    return receipt;
  }

  private encrypt(scope: NativeQueueScope, operation: UserMessage, notBefore: number, createdAt: number,
    expiresAt: number, deliveryMode?: TaskDispatch['deliveryMode']) {
    const job = TaskDispatch.parse({ type: 'task.dispatch', origin: 'computer', jobId: operation.messageId,
      token: randomBytes(32).toString('hex'), sessionId: scope.sessionId, operation, notBefore, expiresAt, createdAt,
      deliveryMode });
    const envelope = JSON.parse(sealEnvelope({ ...this.options.config, role: 'phone',
      peerPublicKey: this.options.config.myPublicKey }, job, 'machine', {
      recipientRouting: true, deliveryId: job.jobId, ttlMs: expiresAt - Date.now() }));
    envelope.expiresAt = expiresAt;
    return { header: { id: job.jobId, scope, createdAt, notBefore, expiresAt,
      intent: digest({ scope, operation, notBefore, createdAt, deliveryMode }) },
      body: { notBefore, expiresAt, acceptanceHash: createHash('sha256').update(job.token).digest('hex'), envelope } };
  }

  private retireIfTerminal(receipt: TaskJobReceipt): void {
    if (['completed', 'cancelled', 'expired'].includes(receipt.state)) this.store.retire(receipt.id);
  }
}
