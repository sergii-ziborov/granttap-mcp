import { createHash } from 'node:crypto';
import type { Payload } from '../../protocol/schema';
import { retainedPayloadOptions } from './index';

/** A Mesh snapshot whose only news is account usage or a passing detail waits this long. */
export const RETAINED_REFRESH_MS = 5 * 60_000;
/** A Mesh snapshot is published plain and then enriched; both are recognised as already sent. */
const RECENT_COPIES = 3;
/**
 * Fields that say when something was looked at, not what it is. `checkedAt` is Cortex's: it alone made every
 * enriched snapshot look new, and three such copies pushed the plain one out of the recent copies as well.
 */
const OBSERVATION_KEYS = new Set(['generatedAt', 'observedAt', 'checkedAt']);

const recent = (list: string[] | undefined, digest: string) =>
  [digest, ...(list ?? []).filter((item) => item !== digest)].slice(0, RECENT_COPIES);

type Model = { provider: string; modelId: string; source?: string };
const isModel = (value: unknown): value is Model => !!value && typeof value === 'object'
  && typeof (value as Model).provider === 'string' && typeof (value as Model).modelId === 'string';
const modelOrder = (model: Model) => `${model.provider}\0${model.modelId}\0${model.source ?? ''}`;

/**
 * What a Mesh snapshot says, without when it was looked at. Every project's
 * snapshot carries this computer's model catalog and account usage, observed
 * anew and in no fixed order on each build. Compared as built, all 92 snapshots
 * on the owner's Mac looked new on every refresh and went to all 17 phones again.
 * Account usage is real news, but the same for every project: it is compared
 * separately and goes with one snapshot, at most every five minutes.
 */
export function comparableMeshState(value: unknown, withUsage = false): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => comparableMeshState(item, withUsage));
    return items.length > 1 && items.every(isModel)
      ? [...items].sort((left, right) => modelOrder(left).localeCompare(modelOrder(right))) : items;
  }
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !OBSERVATION_KEYS.has(key) && (withUsage || key !== 'accountUsage'))
    .map(([key, item]) => [key, comparableMeshState(item, withUsage)]));
}

/**
 * Details that move by themselves while a Project stays as it was: when a chat was last seen and which chats
 * a tool server was seen in. They alone sent every map again each time a phone came back.
 */
const PASSING: Record<string, readonly string[]> = {
  executions: ['updatedAt', 'activeAt'], tasks: ['updatedAt'], mcpServers: ['sessionIds'],
};

function withoutPassing(payload: Payload): unknown {
  return Object.fromEntries(Object.entries(payload).map(([field, value]) => {
    const passing = PASSING[field];
    return [field, passing && Array.isArray(value) ? value.map((row) =>
      Object.fromEntries(Object.entries(row).filter(([key]) => !passing.includes(key)))) : value];
  }));
}

/** Reports sent whole outside a chat's key, over and over: worth remembering when they went. */
export const repeatedWhole = (payload: Payload): boolean => payload.type === 'capability.usage.status'
  || payload.type === 'sessions.status' && !!payload.history;

function olderChats({ sessions, history }: Extract<Payload, { type: 'sessions.status' }>) {
  const current = new Set(sessions.map(({ sessionId }) => sessionId));
  return history?.filter(({ sessionId }) => !current.has(sessionId));
}

type Digests = { same: string; passing: string; usage: { endpoint: string; digest: string }[] };

function digestsOf(payload: Payload): Digests {
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  if (payload.type !== 'mesh.snapshot') {
    // Current chats travel in the smaller catalog too; the one with older chats is news only when those are.
    const same = hash(payload.type === 'sessions.status' ? olderChats(payload)
      : payload.type === 'capability.usage.status' ? comparableMeshState(payload) : payload);
    return { same, passing: same, usage: [] };
  }
  return { same: hash(comparableMeshState(withoutPassing(payload))), passing: hash(comparableMeshState(payload)),
    usage: (payload.modelCatalog ?? []).flatMap(({ endpointId, accountUsage }) => accountUsage?.length
      ? [{ endpoint: endpointId, digest: hash(comparableMeshState(accountUsage, true)) }] : []) };
}

/**
 * The read state one relay connection has already handed over.
 *
 * The relay keeps the latest copy of each state for every phone and replays it
 * when a phone joins, so giving it the same copy again only spends upload. The
 * monitor republished every Mesh snapshot and every chat head on each catalog
 * refresh, sealed once for each paired phone: on the owner's Mac 92 projects,
 * 17 phones and several megabytes a second, with the computer's heartbeat and
 * its replies queued behind them.
 */
export class RetainedStateLedger {
  private readonly sent = new Map<string, { same: string[]; passing: string[]; at: number }>();
  /** One reading of an account's limits, whichever Project's snapshot carried it: the phone keeps the newest. */
  private readonly usageSent = new Map<string, { digests: string[]; at: number }>();
  private readonly digests = new WeakMap<object, Digests>();

  constructor(private readonly now: () => number = Date.now) {}

  private slot(payload: Payload, recipient: string) {
    const { stateKey } = retainedPayloadOptions(payload);
    if (!stateKey) return undefined;
    let digest = this.digests.get(payload);
    if (!digest) this.digests.set(payload, digest = digestsOf(payload));
    return { key: `${stateKey}\0${recipient}`, same: digest.same, passing: digest.passing,
      usage: digest.usage.map(({ endpoint, digest: value }) => ({ key: `${endpoint}\0${recipient}`, digest: value })) };
  }

  /**
   * True when the relay already holds this state from this connection. A copy whose only news is a passing
   * detail, or account usage no other snapshot has carried, counts as held for five minutes.
   */
  unchanged(payload: Payload, recipient: string): boolean {
    const slot = this.slot(payload, recipient);
    const entry = slot ? this.sent.get(slot.key) : undefined;
    if (!slot || !entry || !entry.same.includes(slot.same)) return false;
    // A copy still being published stays recent, however often the other one changes.
    entry.same = recent(entry.same, slot.same);
    if (!entry.passing.includes(slot.passing) && this.now() - entry.at >= RETAINED_REFRESH_MS) return false;
    return slot.usage.every(({ key, digest }) => {
      const usage = this.usageSent.get(key);
      return !!usage && (usage.digests.includes(digest) || this.now() - usage.at < RETAINED_REFRESH_MS);
    });
  }

  /** Note a state the relay now holds. */
  remember(payload: Payload, recipient: string): void {
    const slot = this.slot(payload, recipient);
    if (!slot) return;
    const at = this.now(), entry = this.sent.get(slot.key);
    this.sent.set(slot.key, { same: recent(entry?.same, slot.same), passing: recent(entry?.passing, slot.passing), at });
    for (const { key, digest } of slot.usage) {
      this.usageSent.set(key, { digests: recent(this.usageSent.get(key)?.digests, digest), at });
    }
  }

  /** A new connection or a new phone starts with nothing handed over. */
  forget(): void {
    this.sent.clear();
    this.usageSent.clear();
  }
}
