import { z } from 'zod';
import { CodingAgent } from '../primitives';
import { WorkstationSettings, WorkstationSnapshot } from './workstation';

const identifier = z.string().trim().min(1).max(160);
/** sha256 of the phone's public key, hex: names a phone without sending its key. */
export const PairedPhoneId = z.string().regex(/^[a-f0-9]{64}$/);
export const PHONE_ACTIONS = ['phones-remove', 'phones-remove-stale', 'phones-unpair-self'] as const;
export const DeviceManagementAction = z.enum([
  'status', 'clear-cache', 'runtime-update', 'runtime-install', 'runtime-restart',
  'provider-login', 'provider-login-code', 'provider-login-cancel', 'provider-restart', 'provider-update',
  ...PHONE_ACTIONS,
  // Measure where the space went now; change when this computer measures on its own.
  'workstation-scan', 'workstation-settings',
]);
export const DeviceManagementRequest = z.object({
  type: z.literal('device.manage'),
  requestId: identifier,
  computerId: identifier.optional(),
  action: DeviceManagementAction,
  agent: CodingAgent.optional(),
  operationId: identifier.optional(),
  interruptActiveTasks: z.boolean().optional(),
  // An authorization code is ephemeral input to the native CLI, never a chat message.
  code: z.string().min(1).max(4_096).optional(),
  /** `phones-remove`: the other phones to remove. */
  phoneIds: z.array(PairedPhoneId).min(1).max(32).optional(),
  /** `phones-remove-stale`: remove the other phones idle for at least this many days. */
  notSeenForDays: z.number().int().min(1).max(3_650).optional(),
  /** `workstation-settings`: the new settings. */
  workstation: WorkstationSettings.optional(),
  createdAt: z.number().finite(),
}).strict().superRefine((value, ctx) => {
  if ((value.action === 'workstation-settings') !== (value.workstation != null)) {
    ctx.addIssue({ code: 'custom', path: ['workstation'], message: 'workstation-settings names its settings, and only it does' });
  }
  if ((value.action === 'phones-remove') !== (value.phoneIds != null)) {
    ctx.addIssue({ code: 'custom', path: ['phoneIds'], message: 'phones-remove names its phones, and only it does' });
  }
  if ((value.action === 'phones-remove-stale') !== (value.notSeenForDays != null)) {
    ctx.addIssue({ code: 'custom', path: ['notSeenForDays'], message: 'phones-remove-stale names its days, and only it does' });
  }
  // A paired phone can recover the runtime before its first status response.
  // The handler still authenticates the paired controller and checks any supplied identity.
  if (value.action !== 'status' && value.action !== 'runtime-update' && !value.computerId) {
    ctx.addIssue({ code: 'custom', path: ['computerId'], message: 'A mutation requires the observed computer identity' });
  }
  if (value.action.startsWith('provider-') && !value.agent) {
    ctx.addIssue({ code: 'custom', path: ['agent'], message: 'Provider actions require a provider' });
  }
  if (value.action === 'provider-login-code' && (!value.operationId || !value.code)) {
    ctx.addIssue({ code: 'custom', path: ['operationId'], message: 'The pending native login owns the code' });
  }
  if (value.code != null && value.action !== 'provider-login-code') {
    ctx.addIssue({ code: 'custom', path: ['code'], message: 'Codes are accepted only by the pending login' });
  }
});
export type DeviceManagementRequest = z.infer<typeof DeviceManagementRequest>;

export const DeviceCacheCategory = z.object({
  id: identifier, name: z.string().min(1).max(100),
  bytes: z.number().int().nonnegative(), reclaimableBytes: z.number().int().nonnegative(),
});
export const DeviceProviderState = z.object({
  agent: CodingAgent, installed: z.boolean(), version: z.string().max(80).optional(),
  authentication: z.enum(['signed-in', 'signed-out', 'unknown', 'not-installed']),
  loginSupported: z.boolean(), restartSupported: z.boolean(),
  updateSupported: z.boolean().optional(),
  activeRequests: z.number().int().nonnegative(),
  lastSuccessfulTurnAt: z.number().int().positive().optional(),
});
/** Why a newer runtime waits on the computer, as its monitor tells it; see `runtime-updates/drain/state.ts`. */
export const RuntimeUpdateHold = z.object({
  version: z.string().min(1).max(80).optional(),
  phase: z.enum(['holding', 'handing-over', 'waiting', 'start-check-failed']),
  since: z.number().nonnegative().optional(),
  holdUntil: z.number().nonnegative().optional(),
  nextAttemptAt: z.number().nonnegative().optional(),
  afterRunsEnd: z.boolean().optional(),
  attempts: z.number().int().nonnegative(),
  blockers: z.array(z.object({
    kind: z.enum(['run', 'answer', 'approval', 'sign-in', 'maintenance', 'command']),
    sessionId: z.string().min(1).max(256).optional(), newTask: z.string().min(1).max(40).optional(),
    since: z.number().nonnegative().optional(), count: z.number().int().positive().optional(),
  })).max(32),
  survivingRuns: z.number().int().nonnegative(),
  updatedAt: z.number().nonnegative(),
  /** The same as one readable sentence. */
  summary: z.string().max(1_000),
});
/** One phone or iPad key this computer accepts. Times are milliseconds; absent means unknown. */
export const PairedPhoneEntry = z.object({
  id: PairedPhoneId,
  label: z.string().regex(/^[a-f0-9]{6}$/),
  name: z.string().min(1).max(80).optional(),
  thisPhone: z.boolean(),
  primary: z.boolean(),
  addedAt: z.number().finite().optional(),
  lastSeenAt: z.number().finite().optional(),
}).strict();
export type PairedPhoneEntry = z.infer<typeof PairedPhoneEntry>;

export const DeviceManagementSnapshot = z.object({
  computerId: identifier, computerName: z.string().min(1).max(200), observedAt: z.number().finite(),
  runtimeVersion: z.string().min(1).max(80), selectedRuntimeVersion: z.string().max(80).optional(),
  runtimeEpoch: identifier,
  availableRuntimeVersion: z.string().max(80).optional(),
  /** Present while a newer runtime waits on this computer: what it waits for, since when, and the next attempt. */
  runtimeUpdateHold: RuntimeUpdateHold.optional(),
  automaticUpdatesEnabled: z.boolean(), runtimeUpdateSupported: z.boolean(), runtimeRestartSupported: z.boolean(),
  cache: z.array(DeviceCacheCategory).max(12), cacheMeasured: z.boolean().optional(),
  providers: z.array(DeviceProviderState).max(CodingAgent.options.length),
  /** Absent from a computer whose MCP predates phone management (0.8.187 and older). */
  phones: z.array(PairedPhoneEntry).max(32).optional(),
  /** Load, where the space went and when it is measured; absent before 0.8.209. */
  workstation: WorkstationSnapshot.optional(),
});
export type DeviceManagementSnapshot = z.infer<typeof DeviceManagementSnapshot>;

export const ProviderLoginProgress = z.object({
  operationId: identifier, agent: CodingAgent,
  phase: z.enum(['starting', 'awaiting-browser', 'awaiting-code', 'signed-in', 'failed', 'cancelled', 'expired']),
  verificationURL: z.string().url().max(8_192).optional(),
  userCode: z.string().max(128).optional(),
  expiresAt: z.number().finite(),
  message: z.string().max(512),
});
export type ProviderLoginProgress = z.infer<typeof ProviderLoginProgress>;

export const DeviceManagementResult = z.object({
  type: z.literal('device.manage.result'), requestId: identifier, computerId: identifier,
  action: DeviceManagementAction, agent: CodingAgent.optional(),
  phase: z.enum(['running', 'completed', 'failed', 'waiting']),
  message: z.string().max(512), createdAt: z.number().finite(),
  snapshot: DeviceManagementSnapshot.optional(), login: ProviderLoginProgress.optional(),
  removedPhoneIds: z.array(PairedPhoneId).max(32).optional(),
});
export type DeviceManagementResult = z.infer<typeof DeviceManagementResult>;
