import { MeshSnapshot, type MeshSnapshot as SnapshotValue } from "../../../../../packages/protocol/schema";
import { preferExecution, preferTask } from "../admin/convergence";
import { upsertBinding } from "../catalog/binding-state";
import { integrationPeerKey } from "../handoff/other-side";
import { mergeBy, mergeWith } from "../store/support";
import { MAX_STORE_PEERS, type StoreState } from "../store/state";
import { preferScopedExecution } from '../store/receipts/execution-merge';

export function mergeSnapshotState(state: StoreState, input: SnapshotValue): void {
  const snapshot = MeshSnapshot.parse(input);
  const candidate = structuredClone(state);
  const existing = candidate.projects.find((item) => item.projectId === snapshot.projectId);
  if (existing && existing.canonicalRepositoryId !== snapshot.project.canonicalRepositoryId) {
    throw new Error("Project identity conflict");
  }
  // repositoryRoot is an endpoint-local path. A snapshot from another
  // computer cannot replace this endpoint's verified checkout binding.
  // Whether a Mesh is superseded is this endpoint's reading of its own folders, made at publication.
  const { supersededBy: _published, ...incoming } = snapshot.project;
  const project = {
    ...incoming,
    repositoryRoot: existing?.repositoryRoot,
  };
  candidate.projects = mergeBy(candidate.projects, [project], (item) => item.projectId);
  for (const binding of snapshot.bindings ?? []) {
    // Only a computer itself says that its folder is back; a copy another one still carries does not.
    const known = candidate.bindings.find((item) => item.bindingId === binding.bindingId);
    if (known && !known.available && binding.available && snapshot.publisherEndpointId
      && binding.endpointId !== snapshot.publisherEndpointId) continue;
    candidate.bindings = upsertBinding(candidate, binding).bindings;
  }
  candidate.peers = mergeBy(candidate.peers, snapshot.peers ?? [], integrationPeerKey)
    .slice(-MAX_STORE_PEERS);
  candidate.tasks = mergeWith(candidate.tasks, snapshot.tasks, (item) => item.taskId, preferTask);
  candidate.events = mergeBy(candidate.events, snapshot.events, (item) => item.eventId).slice(-512);
  candidate.executions = mergeWith(
    candidate.executions,
    snapshot.executions,
    (item) => `${item.computerId}\0${item.provider}\0${item.sessionId}`,
    (current, incoming) => preferScopedExecution(candidate, current, incoming),
  );
  candidate.claims = mergeBy(candidate.claims, snapshot.claims, (item) => item.claimId);
  candidate.dependencies = mergeBy(
    candidate.dependencies,
    snapshot.dependencies,
    (item) => `${item.taskId}\0${item.dependsOnTaskId}`,
  );
  for (const incoming of snapshot.knowledge ?? []) {
    const known = candidate.knowledge.find((item) => item.projectId === incoming.projectId
      && item.recordId === incoming.recordId);
    if (known && JSON.stringify(known) !== JSON.stringify(incoming)) {
      throw new Error("Project knowledge identity conflict");
    }
  }
  candidate.knowledge = mergeBy(candidate.knowledge, snapshot.knowledge ?? [],
    (item) => `${item.projectId}\0${item.recordId}`).slice(-256);
  Object.assign(state, candidate);
}
