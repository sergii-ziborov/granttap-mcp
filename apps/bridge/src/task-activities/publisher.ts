import { createHash, randomUUID } from 'node:crypto';
import type { PeerConfig } from '../../../../packages/core/relay-client';
import type { ProviderAccountUsage, SessionsStatus } from '../../../../packages/protocol/schema';
import { sealWithTransferKey } from '../../../../packages/core/crypto';
import { MORE_LIMIT_AGENTS, taskActivityLimits, taskActivitySnapshot } from './presentation';
import { phoneWatch } from '../phone-watch';
import { activitySubscription } from './subscription';
import { activityHTTP, type ActivityHTTP } from './transport';

export type ActivityPublisherOptions = {config: PeerConfig; catalog: () => SessionsStatus | null | undefined;
  isLeader: () => boolean; peerAllowed: (key: string) => boolean; http?: ActivityHTTP; now?: () => number;
  /** This computer's account limits, as its Mesh catalog reports them. */
  usage?: () => ProviderAccountUsage[];
  /** No phone is there; `phoneWatch` unless a test replaces it. */
  away?: () => boolean};

/** A separate single-flight lane consumes the published catalog; it never discovers providers. */
export class TaskActivityPublisher {
  private pending?: Promise<void>;
  private closed = false;
  /** Lock Screen cards the relay last listed; undefined until it was asked once. */
  private known?: number;
  private readonly receipts = new Map<string, {fingerprint: string; sentAt: number}>();
  private readonly http: ActivityHTTP;
  constructor(private readonly options: ActivityPublisherOptions) { this.http = options.http ?? activityHTTP(options.config); }

  tick(): Promise<void> {
    if (this.pending) return this.pending;
    this.pending = this.publish().catch(() => {}).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  close(): void { this.closed = true; this.receipts.clear(); }

  private active(): boolean { return !this.closed && this.options.isLeader(); }

  private async publish(): Promise<void> {
    if (!this.active() || !this.options.config.pushAuth) return;
    const now = (this.options.now ?? Date.now)();
    const catalog = this.options.catalog();
    if (!catalog || !Number.isFinite(catalog.generatedAt) || catalog.generatedAt > now + 30_000
      || now - catalog.generatedAt > 90_000) return;
    // A card is added only by an open app: with none known and no phone there, the relay is not asked.
    if (this.known === 0 && (this.options.away ?? (() => phoneWatch.away))()) return;
    const result = await this.http('subscriptions') as {subscriptions?: unknown[]} | null;
    if (!Array.isArray(result?.subscriptions) || result.subscriptions.length > 8) return;
    this.known = result.subscriptions.length;
    let limits: ReturnType<typeof taskActivityLimits> = [], moreLimits: typeof limits = [];
    try {
      const usage = this.options.usage?.() ?? [];
      limits = taskActivityLimits(usage, now);
      moreLimits = taskActivityLimits(usage, now, MORE_LIMIT_AGENTS);
    } catch {}
    const active = new Set<string>();
    for (const record of result.subscriptions) {
      if (!this.active()) return;
      const subscription = activitySubscription(this.options.config, record, this.options.peerAllowed, now);
      if (!subscription) continue;
      active.add(subscription.activityId);
      const snapshot = taskActivitySnapshot(catalog, {...subscription, limits, moreLimits});
      const fingerprint = createHash('sha256').update(JSON.stringify({...snapshot, generatedAt: 0})).digest('hex');
      const prior = this.receipts.get(subscription.activityId);
      if (prior && (now - prior.sentAt < 15_000
        || prior.fingerprint === fingerprint && now - prior.sentAt < 60_000)) continue;
      const event = snapshot.taskCount === 0 ? 'end' : 'update';
      const contentState = sealWithTransferKey(snapshot, subscription.key);
      if (!this.active() || !this.options.peerAllowed(subscription.peerPublicKey)) continue;
      const delivered = await this.http('update', {activityId: subscription.activityId, deliveryId: randomUUID(),
        event, staleDate: Math.floor((catalog.generatedAt + 90_000) / 1_000), contentState}) as
        {accepted?: boolean; closed?: boolean} | null;
      if (delivered?.accepted) this.receipts.set(subscription.activityId, {fingerprint, sentAt: now});
      if (delivered?.closed) this.receipts.delete(subscription.activityId);
    }
    for (const id of this.receipts.keys()) if (!active.has(id)) this.receipts.delete(id);
  }
}
