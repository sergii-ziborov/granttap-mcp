import { z } from 'zod';
import { CodingAgent, VoiceInboxSettings } from '../../../../../packages/protocol/schema';

/**
 * What the chosen importer keeps for one GrantTap account and one recording source. Meeting text
 * is never stored: only short evidence quotes, drafts, decisions and the frozen text of an operation.
 */
const id = z.string().min(1).max(256);
const time = z.number().int().nonnegative();
const short = z.string().max(4_000);

export const Health = z.object({
  status: z.enum(['ok', 'reconnect', 'forbidden', 'backoff', 'paused']),
  until: time.optional(), code: z.string().max(80).optional(), failures: z.number().int().nonnegative().default(0),
}).strict();

export const Source = z.object({
  id, ownerAccount: id, externalAccountHash: z.string().max(128).nullable(), importer: id,
  /** Changes on an explicit hand-over of the importer; decisions made under another epoch are refused. */
  epoch: id, enabled: z.boolean(),
  /** Recordings that existed at connection: never turned into tasks automatically. */
  baseline: z.object({ at: time, ids: z.array(id).max(20_000) }).strict().nullable(),
  cursor: z.string().max(1_024).nullable(), lastSuccessAt: time.nullable(), health: Health,
}).strict();
export type Source = z.infer<typeof Source>;

export const Recording = z.object({
  fileId: id, observedAt: time, createdAt: time.nullable(),
  /** `skipped`: the opening has no start phrase, so the rest is never read. */
  state: z.enum(['waiting', 'read', 'skipped', 'stalled', 'failed', 'review_only']),
  attempts: z.number().int().nonnegative(), retryAt: time.nullable(), readAt: time.nullable(),
  noteHash: z.string().max(128).nullable(), transcriptHash: z.string().max(128).nullable(),
  mode: z.enum(['full', 'transcript', 'note', 'none']).nullable(), reason: z.string().max(80).optional(),
}).strict();
export type Recording = z.infer<typeof Recording>;

const Constraint = z.object({ tag: z.enum(['no_edit', 'plan_only', 'no_commit', 'no_push', 'wait_review', 'other']),
  text: short }).strict();
const Evidence = z.object({ role: z.enum(['request', 'amend', 'cancel']), quote: short, segmentIds: z.array(id).max(64),
  startMs: time.optional(), timeExact: z.boolean(), speakerLabel: z.string().max(200).nullable() }).strict();
export const Route = z.object({ provider: CodingAgent.optional(), profile: z.string().max(120).optional(),
  model: z.string().max(120).optional(), effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']).optional(),
  agentVia: z.string().max(40).optional(), projectId: id.optional(), projectVia: z.string().max(40).optional(),
  projectCandidates: z.array(id).max(20).optional(), computerId: id.optional(), computerVia: z.string().max(40).optional(),
  computerCandidates: z.array(id).max(20).optional(), modelVia: z.string().max(40).optional() }).strict();
export type StoredRoute = z.infer<typeof Route>;

export const DRAFT_STATES = ['ready', 'waiting', 'needs_selection', 'needs_review', 'blocked', 'cancelled', 'suggestion',
  'knowledge', 'later', 'approved', 'dispatching', 'sent', 'unknown', 'rejected'] as const;
/** States a re-read of the recording may no longer change: the person decided or work already left. */
export const SETTLED = new Set(['approved', 'dispatching', 'sent', 'unknown', 'rejected']);

export const StoredDraft = z.object({
  id: z.string().regex(/^vd_[a-f0-9]{16}$/), fileId: id, revision: z.number().int().positive(), group: id,
  kind: z.enum(['new', 'continue', 'research', 'remember', 'suggest']), state: z.enum(DRAFT_STATES),
  spokenAgent: z.string().max(200).nullable(), spokenProject: z.string().max(200).nullable(),
  agentKey: z.string().max(40).nullable(), request: short, result: short.nullable(), due: z.string().max(200).nullable(),
  constraints: z.array(Constraint).max(40), after: z.array(id).max(20), evidence: z.array(Evidence).max(20),
  reasons: z.array(z.string().max(60)).max(30), route: Route,
  /** Fields the person changed by hand; a re-read never overwrites them. */
  editedFields: z.array(z.string().max(40)).max(10),
  /** The exact outgoing text and the digest of text plus route the person sees and approves. */
  text: z.string().max(32_000), payloadDigest: z.string().length(64),
  /** Digest of what the recording itself gave, before any edit: tells a re-read whether the source changed. */
  sourceDigest: z.string().length(64),
  sourceStatus: z.enum(['current', 'changed', 'missing']), createdAt: time, updatedAt: time,
}).strict();
export type StoredDraft = z.infer<typeof StoredDraft>;

export const Decision = z.object({
  commandId: z.string().min(8).max(128), draftId: id, expectedRevision: z.number().int().positive(), epoch: id,
  action: z.enum(['run', 'reject', 'later', 'edit']), peer: z.string().max(256), payloadDigest: z.string().max(64), at: time,
  outcome: z.enum(['accepted', 'conflict']), conflict: z.string().max(40).optional(), operationId: id.optional(),
}).strict();
export type Decision = z.infer<typeof Decision>;

export const Outbox = z.object({
  operationId: z.string().regex(/^vo_[a-f0-9]{32}$/), draftId: id, revision: z.number().int().positive(),
  payloadDigest: z.string().length(64), text: z.string().max(32_000), route: Route,
  status: z.enum(['reserved', 'dispatching', 'sent', 'unknown', 'failed', 'cancelled']),
  attempts: z.number().int().nonnegative(), messageId: z.string().max(180).optional(),
  receiptRef: z.string().max(180).optional(), lastErrorCode: z.string().max(80).optional(), updatedAt: time,
}).strict();
export type Outbox = z.infer<typeof Outbox>;

export const VoiceInboxState = z.object({
  version: z.literal(1), source: Source.nullable(), recordings: z.array(Recording).max(5_000),
  drafts: z.array(StoredDraft).max(5_000), decisions: z.array(Decision).max(10_000), outbox: z.array(Outbox).max(5_000),
  /** What the owner set up on their device for routing; absent until a device sends it. */
  settings: VoiceInboxSettings.optional(),
}).strict();
export type VoiceInboxState = z.infer<typeof VoiceInboxState>;

export const emptyState = (): VoiceInboxState => ({ version: 1, source: null, recordings: [], drafts: [], decisions: [], outbox: [] });
