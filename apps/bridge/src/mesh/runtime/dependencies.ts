/** The seams the Mesh runtime needs from this computer: state, sessions, git, and transport. */
import type { RelayClient } from "../../../../../packages/core/relay-client";
import type {
  MeshEvent,
  MeshProvider,
  MeshSnapshot,
  SessionInfo,
  TaskCapsule,
} from "../../../../../packages/protocol/schema";
import type { createCodexSession, deliverToSession } from "../../reply";
import type { CloudLaunchInput, CloudLaunchResult } from "../../cloud-runners";
import type { FirstMessage, FirstMessageQueue } from "../../task-transfer/first-message";
import type { MeshStore } from "../store";
import type { createHandoffWorktree } from "./worktree";

type StartResult = Awaited<ReturnType<typeof createCodexSession>>;
type WorktreeResult = NonNullable<ReturnType<typeof createHandoffWorktree>>;

export type MeshRuntimeDependencies = {
  store: () => MeshStore;
  continuations?: () => import("../../task-transfer").TransferContinuations;
  transfers?: () => import('../../task-transfer').PreparedTaskTransfers;
  captureTransferContext?: typeof import('../../task-transfer').captureTransferContext;
  sourceCaptureCurrent?: (session: SessionInfo, capsule: TaskCapsule) => boolean;
  dispatchPreparedTransfer?: (event: MeshEvent, session: SessionInfo,
    confirmContext: () => Promise<boolean>, first?: FirstMessage) => Promise<boolean>;
  /** Puts the comment of a move into the prepared chat's queue; the monitor's own queue when absent. */
  queueFirstMessage?: FirstMessageQueue;
  sessions: () => SessionInfo[];
  /** Observed native configuration for a session on this endpoint. */
  capabilityInventory?: (session: SessionInfo) => SessionInfo;
  computer: () => string;
  now: () => number;
  eventId: () => string;
  providerEnabled: (provider: Exclude<MeshProvider, "grok_bot">) => boolean;
  start: (provider: MeshProvider, prompt: string, cwd: string, model?: string) => Promise<StartResult>;
  deliver: typeof deliverToSession;
  send: (
    client: RelayClient,
    payload: MeshEvent | MeshSnapshot,
    options: { ttlMs: number; wake?: boolean },
  ) => Promise<void>;
  worktree: (
    repository: string,
    taskId: string,
    provider: MeshProvider,
    revision: string,
    operationId?: string,
  ) => WorktreeResult | undefined | null;
  hasCommit: (repository: string, revision: string) => boolean;
  /** Publish the branch a capsule names, when the person asked for it. */
  push: (cwd: string, branch: string | undefined) => { ok: true; remote: string } | { ok: false; error: string };
  /** Bring a commit the capsule names to this checkout; whether it is here now. */
  fetch: (repository: string, revision: string, branch?: string) => boolean;
  /** Whether the checkout's remote already has a commit a cloud runner must fetch. */
  remoteHasCommit?: (cwd: string, revision: string) => boolean;
  /** Start a provider cloud run with the installed CLI. */
  launchCloud?: (input: CloudLaunchInput) => Promise<CloudLaunchResult>;
};
