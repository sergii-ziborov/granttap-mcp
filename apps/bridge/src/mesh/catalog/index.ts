import { basename } from "node:path";
import type {
  MeshProvider,
  MeshTask,
  SessionInfo,
  TaskState,
} from "../../../../../packages/protocol/schema";
import {
  projectIdentity,
  sanitizedRepositoryRemote,
  taskIdentity,
} from "../identity";
import { formerComputerNames } from "../identity/computer";
import type { MeshStore } from "../store";
import { folderIdentity, folderMeshHoldsRemote } from "../local-remote/folder-meshes";
import { phoneStartedMeshes } from "../../task-origins";
import { isCursorTaskCloneId } from "../../sessions/cursor/catalog";
import { localTaskTransfers } from '../../task-transfer';
import { helperRunFolder } from '../../helper-runs';
import { childrenLast, inheritsParentMesh, parentPlacement, type MeshPlacement } from '../../started-by/mesh';
import { chatMeshPin } from '../chat-placement/pins';
import { presentableTitle } from '../../sessions/support/activity-helpers';
import { hasUncommittedWork, inspectRepository, type RepositoryFacts } from "./repository-discovery/repository-facts";
import { bindSessionRepository } from "./repository-discovery/bind-session-repository";
import { checkoutObservation, ensureObservedRepositoryHome } from "./repository-discovery/checkout-observation";
export { hasUncommittedWork, inspectRepository, workingTreeState, type RepositoryFacts } from "./repository-discovery/repository-facts";
export { ensureObservedRepositoryHome } from "./repository-discovery/checkout-observation";
export { bindSessionRepository } from "./repository-discovery/bind-session-repository";
export { inspectRepositoryAsync, inspectWorkingTreeAsync, readRepositoryGit } from "./repository-inspection";
export { prepareMonitorInspection, prepareMonitorSessionInspection } from "./monitor-inspection";
import type { CatalogInspection } from "./monitor-inspection";
export type { CatalogInspection } from "./monitor-inspection";

function provider(value: string): MeshProvider | undefined {
  return ["claude", "codex", "cursor", "grok", "antigravity", "kimi"].includes(value)
    ? value as MeshProvider
    : undefined;
}

/**
 * What to call a Task in a list that spans machines.
 *
 * The chat's own title is what a person recognises. An agent summary is a
 * paragraph about the work, and publishing it verbatim named Tasks with the
 * opening message — so the same chat read one way in the list of live chats and
 * another in the Project. Only its first line is a candidate for a name, and
 * even that is the fallback.
 */
export function meshTaskTitle(session: SessionInfo, agent: string): string {
  const named = presentableTitle(session.title);
  if (named) return named;
  const opening = session.summary
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return (opening ?? `${agent} task`).slice(0, 160);
}

/**
 * A chat with no request and no answer yet names no Task: it is not linked until one appears.
 * Earlier runtimes made such Tasks anyway; snapshots leave them out (`requestlessTask`).
 */
export function hasTaskSubject(session: SessionInfo): boolean {
  return Boolean(presentableTitle(session.title) || session.summary?.trim());
}

/** The chat's newest message, else its request; `hasTaskSubject` holds, so one of them has words. */
function taskGoal(session: SessionInfo): string {
  const goal = session.summary?.trim() ? session.summary : presentableTitle(session.title) ? session.title : undefined;
  return (goal ?? "").slice(0, 1_000);
}

function taskState(session: SessionInfo): TaskState {
  if (session.state === "waiting") return "needs_user";
  if (session.state === "working") return "working";
  // Its turn ended on the provider's error (a used-up limit): nothing goes on until something changes.
  if (session.stopped) return "blocked";
  return "planned";
}

export function linkSessionsToProjects(store: MeshStore, ...input: LinkSessionsInput): SessionInfo[] {
  return store.batch(() => linkSessions(store, ...input));
}

type LinkSessionsInput = Parameters<typeof linkSessions> extends [MeshStore, ...infer Rest] ? Rest : never;

function linkSessions(
  store: MeshStore,
  sessions: SessionInfo[],
  computerId: string,
  inspect: ((cwd: string) => RepositoryFacts) | CatalogInspection = inspectRepository,
  formerNames: string[] = formerComputerNames(),
  /** The chats the phone started here, each with the Mesh it named. */
  phoneMeshes: ReadonlyMap<string, string | undefined> = phoneStartedMeshes(),
): SessionInfo[] {
  localTaskTransfers().reconcileCatalogOwnership(store, computerId);
  // Records kept under a name this computer used to go by are this computer's
  // leftovers, not a second machine: their executions are over and their
  // bindings unavailable.
  store.retireComputerNames(computerId, formerNames);
  // A repository taken out of a folder Mesh to have its own, then bound into another repository's Mesh, goes back out.
  store.releaseStrayRepositories(computerId);
  // Task-tool clones are the parent chat's work. Linking them minted a Task
  // per spawn, and the phone then kept those Tasks forever.
  const visible = sessions.filter((session) => !isCursorTaskCloneId(session.sessionId));
  // A vanished session never says it ended, so sweep first: an execution left
  // open holds the Task, keeps its old title, and keeps its last state.
  store.closeVanishedExecutions(
    computerId,
    new Set(visible.map((session) => session.sessionId)),
    new Set(sessions.flatMap((session) => provider(session.agent) ?? [])),
  );
  // Share one consistent reading within this catalog batch, then discard it.
  // A new Git checkout or origin must be discovered on the next refresh.
  const repositories = new Map<string, RepositoryFacts>();
  const workingTrees = new Map<string, boolean | undefined>();
  const inspectWorkingTree = (cwd: string): boolean | undefined => {
    if (!workingTrees.has(cwd)) workingTrees.set(cwd, typeof inspect === "function"
      ? hasUncommittedWork(cwd) : inspect.workingTree(cwd));
    return workingTrees.get(cwd);
  };
  const inspectOnce = (cwd: string): RepositoryFacts => {
    let facts = repositories.get(cwd);
    if (!facts) {
      facts = typeof inspect === "function" ? inspect(cwd) : inspect.repository(cwd);
      repositories.set(cwd, facts);
    }
    return facts;
  };
  // A chat another chat started follows its parent into the parent's Mesh, so parents go first.
  const placed = new Map<string, MeshPlacement>();
  const linked: SessionInfo[] = [...visible];
  for (const index of childrenLast(visible)) {
    linked[index] = linkSession({ store, session: visible[index]!, computerId, inspect: inspectOnce, inspectWorkingTree, placed,
      phoneMeshes });
  }
  if (typeof inspect !== "function" && inspect.folders) store.recordFolders(computerId, inspect.folders);
  return linked;
}

type LinkInput = {
  store: MeshStore;
  session: SessionInfo;
  computerId: string;
  inspect: (cwd: string) => RepositoryFacts;
  inspectWorkingTree: (cwd: string) => boolean | undefined;
  /** Where this catalog put each chat so far, by provider and session. */
  placed: Map<string, MeshPlacement>;
  phoneMeshes: ReadonlyMap<string, string | undefined>;
};

function linkSession(input: LinkInput): SessionInfo {
  const { store, session, computerId, inspect } = input;
  const agent = provider(session.agent);
  const cwd = session.cwd?.trim();
  // A generator's throwaway folder is not a workspace: registering it minted a Mesh per run.
  if (!agent || !cwd || helperRunFolder(cwd) || !hasTaskSubject(session)) return session;
  const knownTaskId = store.taskForExecution(computerId, agent, session.sessionId);
  const knownProjectId = knownTaskId ? store.task(knownTaskId)?.projectId : undefined;
  const previous = knownProjectId ? store.snapshot(knownProjectId)?.executions.find(row =>
    row.taskId === knownTaskId && row.provider === agent && row.sessionId === session.sessionId
      && row.computerId === computerId && row.workspace === cwd) : undefined;
  const observation = checkoutObservation(session, inspect, previous?.observedRepositoryIds);
  for (const checkout of observation.checkouts) {
    ensureObservedRepositoryHome(store, checkout, computerId, session.lastActivityAt);
  }
  let repository = observation.current ?? inspect(session.worktree ?? cwd);
  if (!repository.worktree && previous?.worktree) {
    const retained = inspect(previous.worktree);
    if (retained.worktree && retained.revision
      && retained.canonicalRepositoryId === previous.repositoryId) repository = retained;
  }
  if (repository.worktree && repository.revision && knownProjectId
    && folderMeshHoldsRemote(store.project(knownProjectId), repository.canonicalRepositoryId)) {
    ensureObservedRepositoryHome(store, repository, computerId, session.lastActivityAt);
  }
  // A chat without a Mesh waits for the next reading: placed by its folder alone, it would found a second one.
  if (repository.unanswered && !knownProjectId) return session;
  const unread = repository.unanswered || repository.missing;
  // The Mesh the person chose for this chat wins over its folder's and its parent's; its folder binds nothing there.
  const natural = store.projectIdForRepository(repository.canonicalRepositoryId, computerId)
    ?? projectIdentity(repository.canonicalRepositoryId);
  const pin = chatMeshPin(session.agent, session.sessionId);
  const pinned = pin !== natural ? pinnedPlacement(store, pin, repository, computerId) : undefined;
  if (pinned) return linkPlaced(input, agent, cwd, knownTaskId, pinned, observation.ids);
  // A child in a folder that is no checkout of its own is its parent's work: no Mesh for its folder.
  if (inheritsParentMesh(session, repository)) return linkStartedChild(input, agent, cwd, knownTaskId);
  // A chat the person took back to its folder's Mesh leaves the Task it had in the Mesh they chose before, and a chat
  // leaves one it was only drawn into.
  const kept = knownProjectId && (unread || !strayChat(input, knownProjectId, natural, repository)) ? knownProjectId : undefined;
  const projectId = (pin === natural ? natural : undefined) ?? kept ?? natural;
  const knownProject = store.project(projectId);
  // A folder that is gone gets no Mesh of its own.
  if (repository.missing && !knownProject) return session;
  const project = knownProject ?? {
    projectId,
    name: basename(repository.root) || "Project",
    repositoryRoot: repository.root,
    canonicalRepositoryId: repository.canonicalRepositoryId,
    baseRemote: repository.baseRemote
      ? sanitizedRepositoryRemote(repository.baseRemote)
      : undefined,
    createdAt: session.startedAt,
  };
  if (!knownProject) store.upsertProject(project);
  bindSessionRepository(store, project, repository, computerId, session.lastActivityAt);
  const taskId = knownTaskId && (store.task(knownTaskId)?.projectId ?? projectId) === projectId
    ? knownTaskId : taskIdentity(projectId, agent, session.sessionId);
  const task: MeshTask = {
    taskId,
    projectId,
    title: meshTaskTitle(session, agent),
    goal: taskGoal(session),
    state: taskState(session),
    ownerSessionId: session.sessionId,
    createdAt: session.startedAt,
    updatedAt: session.lastActivityAt,
  };
  store.upsertTask(task);
  const repositoryId = repository.worktree && !repository.unanswered ? repository.canonicalRepositoryId
    : previous?.repositoryId ?? repository.canonicalRepositoryId;
  input.placed.set(`${session.agent}\0${session.sessionId}`, { projectId, repositoryId });
  store.linkExecution({
    taskId,
    sessionId: session.sessionId,
    provider: agent,
    computerId,
    workspace: cwd,
    repositoryId,
    observedRepositoryIds: observation.ids,
    activeAt: session.lastActivityAt,
    state: session.state, continuedAt: session.transfer?.continuedAt,
    branch: repository.branch ?? session.branch,
    worktree: repository.worktree ?? previous?.worktree,
    uncommitted: input.inspectWorkingTree(repository.worktree ?? cwd),
    startedAt: session.startedAt,
  });
  return { ...session, projectId, taskId, computerId, worktree: repository.worktree ?? previous?.worktree };
}

/**
 * Whether a chat sits in the Mesh of another repository than its own with no claim to it: the phone started it in
 * another Mesh, or it is a run another chat started in a repository taken out of that Mesh. Two Pythilo chats the
 * phone began in ~/dev stayed in GrantTap's Mesh after 0.8.228 let go of the chat guessed to have started them, and
 * bound Pythilo there; the runs they started in Pythilo followed. A chat the person drives keeps its Mesh wherever
 * it works.
 */
function strayChat(input: LinkInput, knownProjectId: string, natural: string, repository: RepositoryFacts): boolean {
  const { phoneMeshes, session, store, computerId } = input;
  const repositoryId = repository.canonicalRepositoryId;
  if (knownProjectId === natural) return false;
  const known = store.project(knownProjectId);
  if (!known || folderIdentity(known.canonicalRepositoryId) || known.canonicalRepositoryId === repositoryId) return false;
  if (phoneMeshes.has(session.sessionId) && phoneMeshes.get(session.sessionId) !== knownProjectId) return true;
  return session.startedBy != null && !folderIdentity(repositoryId)
    && store.bindingRemoved(knownProjectId, computerId, repositoryId);
}

/**
 * A chat another chat started, in a folder that is no checkout of its own, in its parent's Mesh. The
 * folder is bound to nothing. Without its parent's Mesh on this computer the child is in none.
 */
function linkStartedChild(input: LinkInput, agent: MeshProvider, cwd: string, knownTaskId: string | undefined): SessionInfo {
  const parent = parentPlacement(input.session.startedBy!, input.placed, input.store, input.computerId);
  return parent ? linkPlaced(input, agent, cwd, knownTaskId, parent) : input.session;
}

/**
 * The Mesh the person chose for a chat, while this computer holds it: on the chat's own repository when that is
 * bound there, else on the Mesh's, so the phone does not file the Task back under the folder's Mesh.
 */
function pinnedPlacement(store: MeshStore, projectId: string | undefined, repository: RepositoryFacts,
  computerId: string): MeshPlacement | undefined {
  const project = projectId ? store.project(projectId) : undefined;
  if (!project) return undefined;
  const own = store.bindingForEndpoint(repository.canonicalRepositoryId, computerId)?.projectId === project.projectId;
  return { projectId: project.projectId, repositoryId: own ? repository.canonicalRepositoryId : project.canonicalRepositoryId };
}

/** A chat put in a Mesh other than its folder's: a Task there, and nothing bound for its folder. */
function linkPlaced(input: LinkInput, agent: MeshProvider, cwd: string, knownTaskId: string | undefined,
  parent: MeshPlacement, observedRepositoryIds?: string[]): SessionInfo {
  const { store, session, computerId } = input;
  const known = knownTaskId ? store.task(knownTaskId) : undefined;
  // A Task an older runtime made in a Mesh of the child's own folder stays there; the chat moves on.
  const taskId = known?.projectId === parent.projectId ? known.taskId : taskIdentity(parent.projectId, agent, session.sessionId);
  store.upsertTask({
    taskId, projectId: parent.projectId, title: meshTaskTitle(session, agent), goal: taskGoal(session),
    state: taskState(session), ownerSessionId: session.sessionId, createdAt: session.startedAt, updatedAt: session.lastActivityAt,
  });
  store.linkExecution({
    taskId, sessionId: session.sessionId, provider: agent, computerId, workspace: cwd,
    ...(parent.repositoryId ? { repositoryId: parent.repositoryId } : {}),
    observedRepositoryIds,
    activeAt: session.lastActivityAt, state: session.state, continuedAt: session.transfer?.continuedAt,
    branch: session.branch, startedAt: session.startedAt,
  });
  input.placed.set(`${session.agent}\0${session.sessionId}`, parent);
  return { ...session, projectId: parent.projectId, taskId, computerId };
}
