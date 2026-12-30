import { basename } from "node:path";
import type { SessionInfo } from "../../../../../../packages/protocol/schema";
import { sessionEditedWorktrees } from "../../../sessions/support/repository-checkout/edit-worktrees";
import { helperRunFolder } from "../../../helper-runs";
import { projectIdentity } from "../../identity";
import type { MeshStore } from "../../store";
import { bindSessionRepository } from "./bind-session-repository";
import type { RepositoryFacts } from "./repository-facts";

export function checkoutObservation(
  session: SessionInfo, inspect: (cwd: string) => RepositoryFacts, previouslyObserved: readonly string[] = [],
): { current?: RepositoryFacts; checkouts: RepositoryFacts[]; ids?: string[] } {
  const paths = sessionEditedWorktrees(session).filter(path => !helperRunFolder(path));
  const repositories = new Map<string, RepositoryFacts>();
  for (const path of paths) {
    const facts = inspect(path);
    if (facts.worktree && facts.canonicalRepositoryId.length <= 512) {
      repositories.set(facts.canonicalRepositoryId, facts);
    }
  }
  const ids = [...previouslyObserved.filter(id => !repositories.has(id)), ...repositories.keys()].slice(-12);
  const base = session.cwd && paths.length ? inspect(session.cwd) : undefined;
  const uniqueEdit = !base?.worktree && ids.length === 1 ? repositories.get(ids[0]!) : undefined;
  return {
    current: session.worktree ? undefined : uniqueEdit,
    checkouts: [...repositories.values()],
    ids: ids.length ? ids.sort() : undefined,
  };
}

/** Give a confirmed independent repository a destination without re-parenting the existing Task. */
export function ensureObservedRepositoryHome(
  store: MeshStore, repository: RepositoryFacts, computerId: string, at: number,
): void {
  if (repository.unanswered || repository.missing) return;
  const repositoryId = repository.canonicalRepositoryId;
  const routed = store.projectIdForRepository(repositoryId, computerId);
  const local = store.bindingForEndpoint(repositoryId, computerId);
  if (local && local.projectId === routed && local.available && local.localPathHint) return;
  const known = routed ? store.project(routed) : undefined;
  const projectId = known && (known.canonicalRepositoryId === repositoryId || known.projectId === local?.projectId)
    ? known.projectId : projectIdentity(repositoryId);
  if (store.bindingRemoved(projectId, computerId, repositoryId)) return;
  const project = store.project(projectId) ?? {
    projectId, name: basename(repository.root) || "Repository", repositoryRoot: repository.root,
    canonicalRepositoryId: repository.canonicalRepositoryId, baseRemote: repository.baseRemote, createdAt: at,
  };
  if (!store.project(projectId)) store.upsertProject(project);
  bindSessionRepository(store, project, repository, computerId, at);
}
