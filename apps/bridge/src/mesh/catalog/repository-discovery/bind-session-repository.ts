import { basename } from "node:path";
import type { Project } from "../../../../../../packages/protocol/schema";
import { projectBindingIdentity, sanitizedRepositoryRemote } from "../../identity";
import { readIntegrationMap } from "../../observed/integration-map";
import type { MeshStore } from "../../store";
import { folderMeshHoldsRemote, otherRepositoryMesh } from "../../local-remote/folder-meshes";
import { queueProjectBindingSync } from "../../../engine/runtime/engine-projects";
import type { RepositoryFacts } from "./repository-facts";

/**
 * Bind the chat's checkout to its Project on this computer. A repository the
 * person took out of that Project here stays out, however many chats run in it.
 *
 * A repository with its own remote is never bound to a Mesh made for a folder
 * without Git: a task begun in `~/dev` that works in `~/dev/app` stays in the
 * folder Mesh with its history, and `app` keeps its own Mesh. A binding such a
 * task made before this rule is taken out of the folder Mesh, so the
 * repository's new chats, which already route past it, can bind it to its own.
 *
 * Nor is a repository with its own remote bound to the Mesh of another such
 * repository because a chat kept there works in it: the chat's execution names
 * it, and it keeps its own Mesh. A chat begun for GrantTap that went on to work
 * in Pythilo bound Pythilo to GrantTap's Mesh, and every Pythilo chat followed.
 * Only the person puts it there; a binding they made is kept up to date.
 *
 * A folder that is gone is not bound: nothing can start there. A binding it already has stays, as
 * `recordFolders` last found it.
 */
export function bindSessionRepository(
  store: MeshStore, project: Project, repository: RepositoryFacts, computerId: string, lastSeenAt: number,
): void {
  // Without its remote a checkout looks like a plain folder and would get a second Mesh.
  if (repository.unanswered || repository.missing) return;
  const { projectId } = project;
  const repositoryId = repository.canonicalRepositoryId;
  if (folderMeshHoldsRemote(project, repositoryId)) {
    store.releaseFromFolderMesh(computerId, repositoryId);
    return;
  }
  if (store.bindingRemoved(projectId, computerId, repositoryId)) return;
  let knownBinding = store.bindingForEndpoint(repositoryId, computerId);
  if (knownBinding && knownBinding.projectId !== projectId
    && store.releaseFromFolderMesh(computerId, repositoryId)) knownBinding = undefined;
  if (knownBinding?.projectId !== projectId && otherRepositoryMesh(project, repositoryId)) return;
  const binding = {
    bindingId: knownBinding?.bindingId
      ?? projectBindingIdentity(projectId, computerId, repository.canonicalRepositoryId),
    projectId,
    endpointId: computerId,
    repositoryId: repository.canonicalRepositoryId,
    displayName: knownBinding?.displayName ?? (basename(repository.root) || "Repository"),
    localPathHint: repository.root,
    available: true,
    revision: repository.revision,
  };
  try {
    store.upsertBinding(binding);
    store.recordIntegrationPeers(
      projectId, repository.canonicalRepositoryId, readIntegrationMap(repository.root),
    );
    void queueProjectBindingSync(project, {
      summary: binding,
      localRoot: repository.root,
      canonicalRemote: repository.baseRemote
        ? sanitizedRepositoryRemote(repository.baseRemote)
        : undefined,
      lastSeenAt,
    });
  } catch {
    // Reported as an absent binding rather than an absent Mesh.
  }
}
