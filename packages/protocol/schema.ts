/** Public encrypted wire protocol entry point. */
import { z } from "zod";
import { DeviceManagementRequest, DeviceManagementResult } from './messages/device/management';
export * from './messages/device/management';
export * from './messages/device/workstation';
import { TaskSchedulesRequest, TaskSchedulesResult } from './task-schedules';
export * from './task-schedules';
import { TaskAutomationsRequest, TaskAutomationsResult } from './task-automations';
export * from './task-automations';
import { ProjectTransportSet, ProjectTransportAck } from './task-network';
export * from './task-network';
import { TaskTransferContinue, TaskTransferContinueResult } from "./task-transfer";
export * from "./task-transfer";
import { TaskDispatch } from "./task-dispatch";
export { TaskDispatch } from "./task-dispatch";
import { TaskQueueReorder, TaskQueueReorderResult } from "./task-dispatch/reorder";
export * from "./task-dispatch/reorder";
import { TaskQueueEdit, TaskQueueEditResult } from "./task-dispatch/edit";
export * from "./task-dispatch/edit";
import { TaskQueueControl, TaskQueueControlResult } from "./task-dispatch/control";
export * from "./task-dispatch/control";
import { VoiceInboxChanged, VoiceInboxDecide, VoiceInboxDelivery, VoiceInboxDetail, VoiceInboxEdit, VoiceInboxList,
  VoiceInboxResult, VoiceInboxSettingsSet, VoiceSourceManage, VoiceSourceStatus } from "./voice-inbox";
export * from "./voice-inbox";
import { SessionImageQuery, SessionImageChunk } from './messages/session-images';
import { ChatsRead, ChatsReadResult, ComputerCheck, ComputerCheckResult } from './messages/computer-check';
export * from './messages/computer-check';
import { SessionPulses, SessionPulsesSubscription } from './messages/live-map';
export * from './messages/live-map';
import { SessionWorkspaceQuery, SessionWorkspaceResult } from './messages/sessions/workspace';
export { SessionWorkspaceQuery, SessionWorkspaceResult } from './messages/sessions/workspace';
import { ProjectCodeFileQuery, ProjectCodeFileResult } from './messages/mesh/graph/code-file';
export * from './messages/mesh/graph/code-file';
import { SessionChangesQuery, SessionChangesResult, SessionCommit, SessionCommitResult } from './messages/sessions/working-tree';
export { SessionWorkingTree, SessionWorktree, SessionChangesQuery, SessionChangesResult, SessionCommit, SessionCommitResult } from './messages/sessions/working-tree';
export { SessionImageQuery, SessionImageChunk } from './messages/session-images';
import { ProviderHookTrust, ProviderHookTrustResult } from "./messages/provider-hooks";
import { SkillShare, SkillShareResult } from "./messages/skill-share";
export * from "./messages/skill-share";
import { SkillManage, SkillManageResult } from "./messages/skill-manage";
export * from "./messages/skill-manage";
import { MeshChatFolders, MeshChatFoldersResult, MeshChatMove, MeshChatMoveResult } from "./messages/mesh/chat-move";
export * from "./messages/mesh/chat-move";
import { SignInRequest, SignInResult } from "./messages/sign-in";
export * from "./messages/sign-in";
import {
  ApprovalDecision,
  ApprovalRequest,
  ApprovalResolved,
  ApprovalsStatus,
} from "./messages/approvals";
import { CapabilityUsageStatus } from "./messages/capabilities";
import {
  AgentEvent,
  DeliveryArrival,
  DeliveryReceipt,
  DeliveryReceiptQuery,
  MAX_ATTACHMENT_BASE64_CHARS,
  SessionEventsRequest,
  SessionsRefresh,
  SessionSubscription,
  UserAttachmentUpload,
  UserMessage,
  TaskCreate,
  HostGrant,
} from "./messages/interaction";
import { AgentId, Role } from "./messages/primitives";
import {
  MeshEndpointPolicy,
  MeshEvent,
  MeshClaimRelease,
  MeshClaimReleaseResult,
  MeshHandoffPrepare,
  MeshRepositoryEdit,
  MeshRepositoryEditResult,
  MeshRepositoryList,
  MeshRepositoryQuery,
  MeshSnapshot,
  ProjectCapabilityRequestSet,
} from "./messages/mesh";
import { MachineLoad } from "./messages/machine";
import { PairingJoin } from "./messages/pairing-join";
import { ControllerPairOffer, ControllerPairRequest } from "./messages/device/controller-pairing";
import { AccountMachineLink } from "./messages/device/account-machine-link";
import { KnowledgeWrite, KnowledgeWriteResult } from "./messages/mesh/knowledge/write";
import { ProjectKnowledgeQuery, ProjectKnowledgePage } from "./messages/mesh/knowledge/refresh";
import { MeshInvocationPage, MeshInvocationQuery } from "./messages/mesh/invocations";
import {
  ProjectPolicyAck,
  ProjectPolicyRejected,
  ProjectPolicySet,
  ProjectPolicyStatus,
} from "./messages/project-policy";
import {
  ConfigSet,
  ConfigCommandResult,
  SessionAccessSet,
  SessionActivity,
  SessionCompact,
  SessionCompactResult,
  SessionControl,
  SessionControlResult,
  ToolUpdate,
  ToolUpdateResult,
  SessionKeyGrant,
  SessionMcpSet,
  SessionSealed,
  SessionShellSet,
  SessionAutoContinueSet,
  SessionAutoCompactSet,
  SessionSkillSet,
  SessionsStatus,
  SessionsHistoryQuery,
  SessionsHistoryPage,
  SessionsChildren,
} from "./messages/sessions";

export * from "./messages/provider-hooks";
export * from "./messages/approvals";
export * from "./messages/capabilities";
export * from "./messages/interaction";
export * from "./messages/machine";
export * from "./messages/pairing-join";
export * from "./messages/device/controller-pairing";
export * from "./messages/device/account-machine-link";
export * from "./messages/mesh/knowledge/write";
export * from "./messages/mesh/knowledge/refresh";
export * from "./messages/mesh";
export * from "./messages/mesh/invocations";
export * from "./messages/primitives";
export * from "./messages/project-policy";
export * from "./messages/sessions";

export const PROTOCOL_VERSION = 1 as const;

/** First payload each side sends after connecting (identifies the device). */
export const Hello = z.object({
  type: z.literal("hello"),
  role: Role,
  deviceName: z.string(),
  createdAt: z.number(),
});
export type Hello = z.infer<typeof Hello>;

/**
 * Cheap proof that the machine publisher is alive.
 *
 * Catalog freshness cannot carry this: a full provider scan is unbounded work,
 * so a healthy but busy computer would read as dead and the phone would purge
 * its chat list. Liveness travels on its own fixed cadence and stays transient —
 * it must never occupy the durable relay mailbox.
 */
export const MachineHeartbeat = z.object({
  type: z.literal("machine.heartbeat"),
  machine: z.string().catch("machine"),
  createdAt: z.number().catch(() => Date.now()),
  taskQueueImmediate: z.boolean().optional(),
  taskScheduleControls: z.boolean().optional(),
  /** Continues a chat stopped by its subscription limit when the limit resets, and takes `session.autocontinue.set`. */
  limitAutoContinue: z.boolean().optional(),
  taskActivityPreviews: z.boolean().optional(),
  /** Runs GrantTap's own automations in any agent's chat and answers `task.automations`. */
  taskAutomations: z.boolean().optional(),
  /** Reorders a chat's queued messages it holds and has not started, and answers `task.queue.reorder`. */
  taskQueueReorder: z.boolean().optional(),
  /** Changes the text of a chat's queued message it holds and has not started, and answers `task.queue.edit`. */
  taskQueueEdit: z.boolean().optional(),
  /** Keeps a chat's waiting messages in its own queue when they come straight from the phone (`user.message` with
   * `queue`), runs them without it, and takes `task.queue.control`. */
  taskQueueDirect: z.boolean().optional(),
  /** Makes a repository's Skill one every project here can use, or writes a new one (`skill.share`). */
  skillShare: z.boolean().optional(),
  /** Turns a Skill off for every agent here and back on, removes or edits a personal one (`skill.manage`). */
  skillManage: z.boolean().optional(),
  /** Force-restarts a chat whose run hangs (`session.control` with `restart`). */
  sessionRestart: z.boolean().optional(),
  /** Puts a chat in the Mesh the phone names (`mesh.chat.move`). */
  meshChatMove: z.boolean().optional(),
  /** Starts a moved Task with the comment of the move, and takes `targetEffort` for it (`mesh.handoff.prepare`). */
  handoffStart: z.boolean().optional(),
  /** Lists the repositories in a chat's folder with no Mesh, and makes one for a move that names it (`mesh.chat.folders`). */
  meshChatFolders: z.boolean().optional(),
  /** Can read a recording source into Voice Inbox cards and answers `voice.*`. */
  voiceInbox: z.boolean().optional(),
  /** A recording source is connected here: this computer is the owner's Voice Inbox. */
  voiceInboxImporter: z.boolean().optional(),
  /** Answers `voice.inbox.list` with `since` and `limit`: only the cards changed after a device's marker. */
  voiceInboxSince: z.boolean().optional(),
  /** Answers `computer.check` and `chats.read`; a phone that uses them is no longer sent load and transcripts unasked. */
  computerCheck: z.boolean().optional(),
});
export type MachineHeartbeat = z.infer<typeof MachineHeartbeat>;

// Mesh payloads carry cross-field task/project scope checks, so they are
// ZodEffects rather than plain objects. A regular union preserves those checks
// while keeping the same strict `type` discriminator on every member.
export const Payload = z.union([
  TaskSchedulesRequest,
  TaskSchedulesResult,
  TaskAutomationsRequest,
  TaskAutomationsResult,
  VoiceInboxList,
  VoiceInboxDetail,
  VoiceInboxDecide,
  VoiceInboxEdit,
  VoiceInboxResult,
  VoiceInboxChanged,
  VoiceSourceStatus,
  VoiceSourceManage,
  VoiceInboxSettingsSet,
  VoiceInboxDelivery,
  DeviceManagementRequest,
  DeviceManagementResult,
  ApprovalRequest,
  ApprovalDecision,
  ApprovalResolved,
  ApprovalsStatus,
  UserMessage,
  TaskCreate,
  HostGrant,
  UserAttachmentUpload,
  DeliveryArrival,
  DeliveryReceipt,
  DeliveryReceiptQuery,
  AgentEvent,
  SessionSubscription,
  SessionEventsRequest,
  SessionsRefresh,
  SessionActivity,
  SessionPulses,
  SessionPulsesSubscription,
  SessionImageQuery,
  SessionImageChunk,
  SessionWorkspaceQuery,
  SessionWorkspaceResult,
  ProjectCodeFileQuery,
  ProjectCodeFileResult,
  SessionChangesQuery,
  SessionChangesResult,
  SessionCommit,
  SessionCommitResult,
  CapabilityUsageStatus,
  SessionKeyGrant,
  SessionSealed,
  SessionsStatus,
  SessionsHistoryQuery,
  SessionsHistoryPage,
  SessionsChildren,
  ConfigSet,
  ConfigCommandResult,
  SessionAccessSet,
  SessionMcpSet,
  SessionSkillSet,
  SessionShellSet,
  SessionAutoContinueSet,
  SessionAutoCompactSet,
  SessionCompact,
  SessionCompactResult,
  SessionControl,
  SessionControlResult,
  ToolUpdate,
  ToolUpdateResult,
  ProviderHookTrust,
  ProviderHookTrustResult,
  SkillShare,
  SkillShareResult,
  SkillManage,
  SkillManageResult,
  MeshChatMove,
  MeshChatMoveResult,
  MeshChatFolders,
  MeshChatFoldersResult,
  SignInRequest,
  SignInResult,
  MeshEvent,
  MeshClaimRelease,
  MeshClaimReleaseResult,
  MeshRepositoryQuery,
  MeshRepositoryList,
  MeshRepositoryEdit,
  MeshRepositoryEditResult,
  MeshHandoffPrepare,
  MeshSnapshot,
  ProjectCapabilityRequestSet,
  MeshInvocationQuery,
  MeshInvocationPage,
  ProjectKnowledgeQuery,
  ProjectKnowledgePage,
  MeshEndpointPolicy,
  ProjectPolicySet,
  ProjectPolicyStatus,
  ProjectPolicyAck,
  ProjectPolicyRejected,
  Hello,
  MachineHeartbeat,
  MachineLoad,
  ComputerCheck,
  ComputerCheckResult,
  ChatsRead,
  ChatsReadResult,
  PairingJoin,
  ControllerPairRequest,
  ControllerPairOffer,
  AccountMachineLink,
  KnowledgeWrite,
  KnowledgeWriteResult,
  TaskTransferContinue,
  TaskTransferContinueResult,
  ProjectTransportSet,
  ProjectTransportAck,
  TaskDispatch,
  TaskQueueReorder,
  TaskQueueReorderResult,
  TaskQueueEdit,
  TaskQueueEditResult,
  TaskQueueControl,
  TaskQueueControlResult,
]).superRefine((payload, ctx) => {
  if (payload.type !== "user.message") return;
  const encodedCharacters = payload.attachments?.reduce(
    (total, item) => total + item.data.length,
    0,
  ) ?? 0;
  if (encodedCharacters > MAX_ATTACHMENT_BASE64_CHARS) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["attachments"],
      message: `attachments exceed the ${MAX_ATTACHMENT_BASE64_CHARS}-character encrypted transport budget`,
    });
  }
});
export type Payload = z.infer<typeof Payload>;

/** The routed unit. `nonce`+`box` are the sealed Payload; relay cannot open it. */
export const Envelope = z.object({
  stateGroup: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  stateKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  stateRevision: z.number().int().nonnegative().optional(),
  statePriority: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).optional(),
  recipientKeyId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  v: z.literal(PROTOCOL_VERSION),
  room: z.string(),
  from: Role,
  to: z.union([Role, z.literal("all")]),
  senderId: z.string(),
  deliveryId: z.string().optional(),
  wake: z.boolean().optional(),
  expiresAt: z.number().optional(),
  nonce: z.string(),
  box: z.string(),
});
export type Envelope = z.infer<typeof Envelope>;
