import { z } from 'zod';
import { CodingAgent } from '../messages/primitives';

/**
 * Voice Inbox: drafts that a recorded conversation produced, confirmed on the owner's devices before
 * anything reaches an agent. Only the computer that imports recordings answers; every change names the
 * revision, epoch and digest the screen showed, so a stale screen or a second device never launches twice.
 */
const identifier = z.string().min(1).max(256);
const time = z.number().int().nonnegative();
const draftId = z.string().regex(/^vd_[a-f0-9]{16}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.number().int().positive();
const operationId = z.string().regex(/^vo_[a-f0-9]{32}$/);
const modelId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]*$/).max(160);
const Effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

export const VoiceCardState = z.enum(['ready', 'waiting', 'needs_selection', 'needs_review', 'blocked', 'cancelled',
  'suggestion', 'knowledge', 'later', 'approved', 'dispatching', 'sent', 'unknown', 'rejected']);
export type VoiceCardState = z.infer<typeof VoiceCardState>;

/** A short quote that proves a request, change or withdrawal; never the meeting text around it. */
export const VoiceEvidence = z.object({
  role: z.enum(['request', 'amend', 'cancel']), quote: z.string().min(1).max(600),
  startMs: time.optional(), timeExact: z.boolean(),
}).strict();

export const VoiceCard = z.object({
  id: draftId, fileId: identifier, revision, group: identifier,
  kind: z.enum(['new', 'continue', 'research', 'remember', 'suggest']), state: VoiceCardState,
  provider: CodingAgent.optional(), projectId: identifier.optional(), projectCandidates: z.array(identifier).max(20).optional(),
  /** The computer that would run it, as its Mesh endpoint id, and the model and effort said or chosen. */
  computerId: identifier.optional(), computerCandidates: z.array(identifier).max(20).optional(),
  model: modelId.optional(), effort: Effort.optional(),
  /** What the person heard, when no configured agent matched: shown, never routed. */
  spokenAgent: z.string().max(200).optional(),
  /** The exact outgoing text; Run sends this and nothing else. */
  text: z.string().max(32_000),
  constraints: z.array(z.enum(['no_edit', 'plan_only', 'no_commit', 'no_push', 'wait_review', 'other'])).max(40),
  after: z.array(draftId).max(20),
  /** Why the card waits for the person; readers show a code they do not know as "needs review". */
  reasons: z.array(z.string().regex(/^[a-z][a-z_]{0,59}$/)).max(30),
  evidence: z.array(VoiceEvidence).max(20),
  payloadDigest: digest, sourceStatus: z.enum(['current', 'changed', 'missing']), updatedAt: time,
}).strict();
export type VoiceCard = z.infer<typeof VoiceCard>;

export const VoiceInboxList = z.object({
  type: z.literal('voice.inbox.list'), requestId: identifier, createdAt: time,
  /** Settled cards are listed only when asked for; pending ones always are. */
  includeSettled: z.boolean().optional(), cursor: z.string().max(512).optional(),
  /**
   * A device that already has the cards: only those changed after this `updatedAt` of the computer's, settled
   * ones included, newest first and at most `limit`, with no further page. Asked only of a computer whose
   * heartbeat carries `voiceInboxSince`.
   */
  since: time.optional(), limit: z.number().int().min(1).max(40).optional(),
}).strict();
export type VoiceInboxList = z.infer<typeof VoiceInboxList>;

export const VoiceInboxDetail = z.object({
  type: z.literal('voice.inbox.detail'), requestId: identifier, draftId, createdAt: time,
}).strict();
export type VoiceInboxDetail = z.infer<typeof VoiceInboxDetail>;

const command = { requestId: identifier, commandId: z.string().min(8).max(128), draftId, expectedRevision: revision,
  epoch: identifier, createdAt: time };

export const VoiceInboxDecide = z.object({
  type: z.literal('voice.inbox.decide'), ...command, payloadDigest: digest, action: z.enum(['run', 'reject', 'later']),
}).strict();
export type VoiceInboxDecide = z.infer<typeof VoiceInboxDecide>;

/** What a person may change on a card. Voice never changes policy, pairing or access, and neither does this. */
export const VoiceEditChanges = z.object({
  text: z.string().min(1).max(32_000).refine(value => value.trim().length > 0).optional(),
  provider: CodingAgent.optional(), projectId: identifier.optional(), computerId: identifier.optional(),
  /** `null` clears a model or effort the recording named. */
  model: modelId.nullable().optional(), effort: Effort.nullable().optional(),
  /** The person read the card's review reasons and takes it as theirs. Blocking reasons stay. */
  confirmed: z.literal(true).optional(),
}).strict().refine(value => Object.keys(value).length > 0);
export type VoiceEditChanges = z.infer<typeof VoiceEditChanges>;

export const VoiceInboxEdit = z.object({ type: z.literal('voice.inbox.edit'), ...command, changes: VoiceEditChanges }).strict();
export type VoiceInboxEdit = z.infer<typeof VoiceInboxEdit>;

export const VoiceDecision = z.union([
  z.object({ outcome: z.literal('accepted'), draftId, revision, operationId: operationId.optional() })
    .strict(),
  z.object({ outcome: z.literal('conflict'), draftId, revision: revision.nullable(), conflict: z.string().regex(/^[a-z_]{1,40}$/) })
    .strict(),
]);
export type VoiceDecision = z.infer<typeof VoiceDecision>;

export const VoiceInboxResult = z.object({
  type: z.literal('voice.inbox.result'), requestId: identifier,
  phase: z.enum(['completed', 'failed', 'unavailable']), epoch: identifier.optional(),
  cards: z.array(VoiceCard).max(50), nextCursor: z.string().max(512).optional(),
  /** The answer to a decide or edit; the cards then show the state it left. */
  decision: VoiceDecision.optional(),
  message: z.string().min(1).max(240).optional(), createdAt: time,
}).strict().refine(value => new Set(value.cards.map(card => card.id)).size === value.cards.length
  && new TextEncoder().encode(JSON.stringify(value)).length <= 65_536);
export type VoiceInboxResult = z.infer<typeof VoiceInboxResult>;

/** Tells the owner's devices to list again. Carries ids only. */
export const VoiceInboxChanged = z.object({
  type: z.literal('voice.inbox.changed'), epoch: identifier, changedIds: z.array(draftId).max(200), createdAt: time,
}).strict();
export type VoiceInboxChanged = z.infer<typeof VoiceInboxChanged>;

/**
 * The owner's device asks the computer to connect, check, read now, pause or forget a recording source. `connect`
 * makes the computer send a `signin.request` for the source's page to the same device; tokens stay on the computer.
 */
export const VoiceSourceManage = z.object({
  type: z.literal('voice.source.manage'), requestId: identifier, source: z.enum(['plaud']),
  action: z.enum(['status', 'connect', 'disconnect', 'sync', 'pause', 'resume']), createdAt: time,
}).strict();
export type VoiceSourceManage = z.infer<typeof VoiceSourceManage>;

const label = z.string().trim().min(1).max(120);
export const VoiceModel = z.object({ provider: CodingAgent, id: modelId, label: label.optional(),
  efforts: z.array(Effort).max(6).optional() }).strict();
/** One of the owner's computers as the device knows it: Mesh endpoint id, shown name, spoken names, agents, models. */
export const VoiceComputer = z.object({ id: identifier, name: label, aliases: z.array(label).max(10).optional(),
  providers: z.array(CodingAgent).max(10), models: z.array(VoiceModel).max(40).optional() }).strict();
export const VoiceProject = z.object({ id: identifier, name: label, aliases: z.array(label).max(10).optional(),
  /** Computers that have a folder for the Project. */
  computers: z.array(identifier).max(20).optional() }).strict();
export const VoiceAgentAlias = z.object({ name: label, projectId: identifier.optional(), provider: CodingAgent,
  model: modelId.optional(), effort: Effort.optional() }).strict();

/**
 * What the owner set up on their device, kept by the importing computer for routing: whose voice counts,
 * the start phrases, the Projects, computers and models cards may go to, and saved agent names. Nothing here
 * grants access; a computer still checks its own policy when the work arrives.
 */
export const VoiceInboxSettings = z.object({
  ownerLabels: z.array(z.string().trim().min(1).max(200)).max(10),
  startPhrases: z.array(z.string().trim().min(6).max(200)).max(20).optional(),
  projects: z.array(VoiceProject).max(200), computers: z.array(VoiceComputer).max(12),
  defaultComputer: identifier.optional(), aliases: z.array(VoiceAgentAlias).max(100).optional(),
}).strict();
export type VoiceInboxSettings = z.infer<typeof VoiceInboxSettings>;

export const VoiceInboxSettingsSet = z.object({
  type: z.literal('voice.inbox.settings'), requestId: identifier, settings: VoiceInboxSettings, createdAt: time,
}).strict().refine(value => new TextEncoder().encode(JSON.stringify(value)).length <= 60_000);
export type VoiceInboxSettingsSet = z.infer<typeof VoiceInboxSettingsSet>;

/**
 * The device that ran a card reports what happened to the task it sent: the computer then shows the card
 * as sent, or returns it to the person. Repeating a report changes nothing.
 */
export const VoiceInboxDelivery = z.object({
  type: z.literal('voice.inbox.delivery'), requestId: identifier, draftId, operationId,
  outcome: z.enum(['sent', 'failed']), messageId: z.string().min(1).max(180).optional(),
  code: z.string().regex(/^[a-z_]{1,40}$/).optional(), createdAt: time,
}).strict();
export type VoiceInboxDelivery = z.infer<typeof VoiceInboxDelivery>;

/** The recording source as the importing computer sees it. Never a token, account id or recording title. */
export const VoiceSourceStatus = z.object({
  type: z.literal('voice.source.status'), source: z.enum(['plaud']),
  /** The `voice.source.manage` or `voice.inbox.settings` request this answers. */
  requestId: identifier.optional(),
  status: z.enum(['not_connected', 'connecting', 'disabled', 'ok', 'reconnect', 'forbidden', 'backoff', 'paused']),
  /** Whether the owner's settings reached this computer, so cards can be routed. */
  configured: z.boolean().optional(), epoch: identifier.optional(),
  message: z.string().min(1).max(240).optional(),
  until: time.optional(), lastSuccessAt: time.optional(),
  /** Recordings whose transcript is not ready yet, and cards waiting for the person. */
  waiting: z.number().int().nonnegative().max(100_000).optional(), pending: z.number().int().nonnegative().max(100_000).optional(),
  createdAt: time,
}).strict();
export type VoiceSourceStatus = z.infer<typeof VoiceSourceStatus>;
