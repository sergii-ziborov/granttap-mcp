import { ensureObservedRepositoryHome, inspectRepository, type RepositoryFacts } from "../catalog";
import { canonicalRepositoryIdentity } from "../identity";
import { folderMeshHoldsRemote } from "../local-remote/folder-meshes";
import type { MeshStore } from "../store";
import { computerId } from "../identity/computer";
import { admitNewTask, ExecutionPolicyStoreError, loadExecutionPolicy } from "../runtime/execution-policy";
import { localMeshStore } from "../local-remote/local";
import { allowedModelIds, catalogFromEndpoint } from "../catalog/models";
import { scanSessionHistory, scanSessions } from "../../sessions";

const DETAILS = {
  unknown_workspace: "That project folder is not one of the agent workspaces currently advertised to this phone.",
  not_confirmed: "The pinned host has not confirmed this Project yet.",
  wrong_host: "This Project is pinned to another computer. GrantTap will not start the task here.",
  host_offline: "The pinned host is offline.",
  host_unavailable: "The pinned host grant was withdrawn.",
  model_not_allowed: "That model is not available for this provider on this computer.",
  no_project_binding: "This computer has no Project binding for that folder.",
  wrong_project: "That folder belongs to a different Project on this computer.",
  policy_unavailable: "This Project's execution policy cannot be read; task creation is paused until it is repaired.",
} as const;

export type TaskAdmissionRefusalCode = "workspace_unavailable" | "provider_unavailable" | "policy_denied";

export function taskAdmissionRefusalCode(reason: keyof typeof DETAILS): TaskAdmissionRefusalCode {
  switch (reason) {
    case "unknown_workspace":
    case "no_project_binding":
    case "wrong_project": return "workspace_unavailable";
    default: return "policy_denied";
  }
}

export type CreateTaskEvaluation =
  | { ok: true; projectId?: string }
  | { ok: true; queued: true; deadline: number; projectId: string }
  | { ok: false; reason: keyof typeof DETAILS; detail: string };

/**
 * An explicit projectId may only use this endpoint's own binding.
 * Another computer's row can name the Project for discovery; it cannot admit
 * a create here.
 */
export function resolveCreateTaskProject(input: {
  requestedProjectId?: string;
  endpointBinding?: { projectId: string };
  inferredProjectId?: string;
}): CreateTaskEvaluation {
  const requested = input.requestedProjectId?.trim();
  if (requested) {
    if (!input.endpointBinding) {
      return { ok: false, reason: "no_project_binding", detail: DETAILS.no_project_binding };
    }
    if (input.endpointBinding.projectId !== requested) {
      return { ok: false, reason: "wrong_project", detail: DETAILS.wrong_project };
    }
    return { ok: true, projectId: requested };
  }
  return { ok: true, projectId: input.inferredProjectId };
}

/** A known folder alias may lead to its verified Git checkout on this endpoint. */
function repairFolderBinding(store: MeshStore, repository: RepositoryFacts, endpoint: string, projectId: string) {
  if (!repository.worktree || !repository.revision
    || !folderMeshHoldsRemote(store.project(projectId), repository.canonicalRepositoryId)) return;
  const folderId = canonicalRepositoryIdentity(undefined, repository.worktree);
  const sameCheckout = (path: string | undefined) =>
    path != null && canonicalRepositoryIdentity(undefined, path) === folderId;
  const alias = store.bindingForEndpoint(folderId, endpoint);
  if (alias?.projectId !== projectId || !alias.available || !sameCheckout(alias.localPathHint)) return;
  const current = store.bindingForEndpoint(repository.canonicalRepositoryId, endpoint);
  if (current && !sameCheckout(current.localPathHint)) return;
  // A pinned Project must still be selected and admitted under its own host grant.
  if (loadExecutionPolicy(projectId)?.mode === "pinned") return;
  ensureObservedRepositoryHome(store, repository, endpoint, Date.now());
  const binding = store.bindingForEndpoint(repository.canonicalRepositoryId, endpoint);
  return binding?.available && sameCheckout(binding.localPathHint) ? binding : undefined;
}

export function evaluateCreateTask(input: {
  cwd: string;
  agent: string;
  model?: string;
  projectId?: string;
  localEndpointId?: string;
  hostOnline?: boolean;
  now?: number;
}): CreateTaskEvaluation {
  const endpoint = input.localEndpointId ?? computerId();
  const store = localMeshStore();
  const repository = inspectRepository(input.cwd);
  // Every version of the phone offers another folder for this refusal; an agent cannot start in one that is gone.
  if (repository.missing) return { ok: false, reason: "unknown_workspace", detail: DETAILS.unknown_workspace };
  try {
    const requested = input.projectId?.trim();
    // On an overloaded computer Git can miss its time limit. A folder this computer already offers for
    // the Project is then known by its registered path, not refused as somebody else's.
    const offeredFolder = requested && repository.unanswered && store.hasLocalBinding(requested, input.cwd, endpoint)
      ? { projectId: requested } : undefined;
    const observedBinding = store.bindingForEndpoint(repository.canonicalRepositoryId, endpoint);
    const repaired = requested && !offeredFolder && observedBinding?.projectId !== requested
      ? repairFolderBinding(store, repository, endpoint, requested) : undefined;
    const binding = repaired ?? observedBinding;
    const requestedProjectId = repaired?.projectId ?? requested;
    // A registered checkout can start a task even when this provider has no past chat there.
    // A second checkout with the same remote does not qualify.
    const boundCheckout = offeredFolder || repaired || (requestedProjectId && binding?.projectId === requestedProjectId
      && binding.available && (binding.localPathHint === input.cwd
        || (repository.worktree !== undefined && binding.localPathHint === repository.root)));
    const sessions = scanSessions().sessions;
    const known = boundCheckout || [...sessions, ...scanSessionHistory()].some((session) =>
      (session.agent === input.agent || input.agent === "antigravity" || input.agent === "kimi") && session.cwd === input.cwd);
    if (!known) return { ok: false, reason: "unknown_workspace", detail: DETAILS.unknown_workspace };
    const resolved = resolveCreateTaskProject({
      requestedProjectId, endpointBinding: offeredFolder ?? binding,
      inferredProjectId: store.projectIdForRepository(repository.canonicalRepositoryId, endpoint),
    });
    if (!resolved.ok) return resolved;
    const projectId = resolved.projectId;
    const policy = projectId ? loadExecutionPolicy(projectId) : undefined;
    // The same models the phone was offered for this computer: its agents' own lists and the ones its chats used.
    const catalog = catalogFromEndpoint(endpoint, sessions);
    const admitted = admitNewTask({
      policy,
      localEndpointId: endpoint,
      hostOnline: input.hostOnline ?? true,
      model: input.model,
      allowedModels: allowedModelIds(catalog, undefined, input.agent),
      now: input.now,
    });
    if (!admitted.ok) return { ok: false, reason: admitted.reason, detail: DETAILS[admitted.reason] };
    if ("queued" in admitted && admitted.queued) {
      return { ok: true, queued: true, deadline: admitted.deadline, projectId: projectId ?? "" };
    }
    return { ok: true, projectId };
  } catch (error) {
    if (!(error instanceof ExecutionPolicyStoreError)) throw error;
    return { ok: false, reason: "policy_unavailable", detail: DETAILS.policy_unavailable };
  }
}
