import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { SessionInfo } from "../../../../../../packages/protocol/schema";
import { forgetCheckoutChecks } from "../../../started-by/mesh";
import { projectBindingIdentity, projectIdentity, taskIdentity } from "../../identity";
import { MeshStore } from "../../store";
import { linkSessionsToProjects, type RepositoryFacts } from "..";

const now = 1_800_000_000_000;
const COMPUTER = "MacBook";
const DEV = "/Users/someone/dev";
const GRANTTAP = `${DEV}/nodvox`, GRANTTAP_ID = "github.com/someone/granttap-internal";
const PYTHILO = `${DEV}/pythilo`, PYTHILO_ID = "github.com/someone/pythilo";
const SHARPRUNE = `${DEV}/sharprune`;
const KEEPER = "f15f2ebf-c840-46a0-89cb-dc5c647ab569";
const CHAT = "a1f63988-647e-4d72-9027-5166ee35695d";
const granttapMesh = projectIdentity(GRANTTAP_ID), pythiloMesh = projectIdentity(PYTHILO_ID);
const devMesh = projectIdentity(`local:${DEV}`), sharpruneMesh = projectIdentity(`local:${SHARPRUNE}`);

function freshStore(t: TestContext): MeshStore {
  const root = mkdtempSync(join(tmpdir(), "granttap-stray-repositories-"));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = join(root, "config");
  forgetCheckoutChecks();
  t.after(() => {
    if (previous === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  return new MeshStore(join(root, "mesh.json"), () => now);
}

/** GrantTap and Pythilo are checkouts with a remote; `~/dev` and `~/dev/sharprune` are plain folders. */
function inspect(cwd: string): RepositoryFacts {
  for (const [root, id] of [[GRANTTAP, GRANTTAP_ID], [PYTHILO, PYTHILO_ID]] as const) {
    if (cwd === root || cwd.startsWith(`${root}/`)) {
      return { root, canonicalRepositoryId: id, baseRemote: `https://${id}.git`, worktree: root, revision: "a".repeat(40) };
    }
  }
  return { root: cwd, canonicalRepositoryId: `local:${cwd}` };
}

function chat(sessionId: string, cwd: string, extra: Partial<SessionInfo> = {}): SessionInfo {
  return { sessionId, agent: "claude", title: sessionId, cwd, state: "idle", startedAt: now, lastActivityAt: now + 1_000,
    tokensSession: 0, tokensLastTurn: 0, ...extra };
}

const link = (store: MeshStore, chats: SessionInfo[], phone: Record<string, string | undefined> = {}) =>
  linkSessionsToProjects(store, chats, COMPUTER, inspect, [], new Map(Object.entries(phone)));

function bind(store: MeshStore, projectId: string, repositoryId: string, path: string): void {
  store.upsertBinding({ bindingId: projectBindingIdentity(projectId, COMPUTER, repositoryId), projectId,
    endpointId: COMPUTER, repositoryId, displayName: "pythilo", localPathHint: path, available: true });
}

test("a chat the phone began in ~/dev leaves GrantTap's Mesh for Pythilo's, and Pythilo leaves GrantTap's Mesh", (t) => {
  const store = freshStore(t);
  link(store, [chat(KEEPER, GRANTTAP), chat("sharprune-chat", SHARPRUNE), chat("dev-chat", DEV)]);
  // Pythilo once had no remote and lived in Sharprune's folder Mesh; with its remote it was taken out to have its own.
  bind(store, sharpruneMesh, PYTHILO_ID, PYTHILO);
  assert.ok(store.releaseFromFolderMesh(COMPUTER, PYTHILO_ID));
  // 0.8.226: the phone's chat was guessed to be the GrantTap chat's child and put in its Mesh ...
  const [guessed] = link(store, [chat(CHAT, DEV, { startedBy: { agent: "claude", sessionId: KEEPER } })], { [CHAT]: devMesh });
  assert.equal(guessed!.projectId, granttapMesh);
  // ... and once the guess was let go, the Task kept there bound Pythilo to GrantTap's Mesh (0.8.228–0.8.231).
  bind(store, granttapMesh, PYTHILO_ID, PYTHILO);
  assert.equal(store.projectIdForRepository(PYTHILO_ID, COMPUTER), granttapMesh);
  // A picture run that chat started in Pythilo followed Pythilo's binding into GrantTap's Mesh.
  const run = { ...chat("01a2372d-grok-run", `${PYTHILO}/build/imagegen/job.RLF4Lg`,
    { startedBy: { agent: "claude", sessionId: CHAT } }), agent: "grok" };
  const runTask = taskIdentity(granttapMesh, "grok", run.sessionId);
  store.upsertTask({ taskId: runTask, projectId: granttapMesh, title: "Picture", goal: "Picture", state: "planned",
    ownerSessionId: run.sessionId, createdAt: now, updatedAt: now });
  store.linkExecution({ taskId: runTask, sessionId: run.sessionId, provider: "grok", computerId: COMPUTER,
    workspace: run.cwd!, repositoryId: PYTHILO_ID, activeAt: now, state: "idle", startedAt: now });

  const pythiloChat = chat(CHAT, DEV, { worktree: PYTHILO });
  const [linked, ran] = link(store, [chat(KEEPER, GRANTTAP), pythiloChat, run], { [CHAT]: devMesh }).slice(1);
  assert.equal(linked!.projectId, pythiloMesh, "the chat goes to the repository it works in");
  assert.equal(ran!.projectId, pythiloMesh, "and so does the run it started there");
  assert.equal(store.project(pythiloMesh)?.name, "pythilo");
  assert.equal(store.projectIdForRepository(PYTHILO_ID, COMPUTER), pythiloMesh, "Pythilo is bound to its own Mesh");
  assert.ok(store.bindingRemoved(granttapMesh, COMPUTER, PYTHILO_ID), "and stays out of GrantTap's");
  assert.equal(store.snapshot(granttapMesh)!.executions.some((row) => row.sessionId === CHAT), false);
  assert.deepEqual(store.snapshot(granttapMesh)!.executions.map((row) => row.sessionId), [KEEPER]);

  const [again] = link(store, [pythiloChat], { [CHAT]: devMesh });
  assert.deepEqual([again!.projectId, again!.taskId], [linked!.projectId, linked!.taskId], "and stays there");
  const [keeper] = link(store, [chat(KEEPER, PYTHILO)]);
  assert.equal(keeper!.projectId, granttapMesh, "the GrantTap chat keeps its Mesh while it works in Pythilo");
  assert.equal(store.projectIdForRepository(PYTHILO_ID, COMPUTER), pythiloMesh, "and does not take Pythilo back");
});

test("a chat kept in one repository's Mesh does not bring another repository with a remote into it", (t) => {
  const store = freshStore(t);
  const [first] = link(store, [chat(KEEPER, GRANTTAP)]);
  const [moved] = link(store, [chat(KEEPER, PYTHILO)]);
  assert.deepEqual([moved!.projectId, moved!.taskId], [first!.projectId, first!.taskId], "the chat keeps its Task");
  assert.equal(store.projectIdForRepository(PYTHILO_ID, COMPUTER), undefined, "Pythilo is not bound to GrantTap's Mesh");
  assert.equal(store.snapshot(granttapMesh)!.executions[0]!.repositoryId, PYTHILO_ID, "the execution names it");
  const [own] = link(store, [chat("pythilo-chat", PYTHILO)]);
  assert.equal(own!.projectId, pythiloMesh, "Pythilo's next chat makes its Mesh");
});

test("a repository the person put in another repository's Mesh stays there, and so does a phone chat started there", (t) => {
  const store = freshStore(t);
  link(store, [chat(KEEPER, GRANTTAP)]);
  assert.equal(store.bindRepository({ bindingId: projectBindingIdentity(granttapMesh, COMPUTER, PYTHILO_ID),
    projectId: granttapMesh, endpointId: COMPUTER, repositoryId: PYTHILO_ID, displayName: "pythilo",
    localPathHint: PYTHILO, available: true }).kind, "bound");
  const linked = link(store, [chat("pythilo-chat", PYTHILO), chat(CHAT, DEV, { worktree: PYTHILO })], { [CHAT]: granttapMesh });
  assert.deepEqual(linked.map((item) => item.projectId), [granttapMesh, granttapMesh]);
  assert.equal(store.projectIdForRepository(PYTHILO_ID, COMPUTER), granttapMesh);
  assert.equal(store.bindingRemoved(granttapMesh, COMPUTER, PYTHILO_ID), false);
});

test("a chat the phone began in a folder Mesh stays there while it works in a repository", (t) => {
  const store = freshStore(t);
  const [first] = link(store, [chat(CHAT, DEV)], { [CHAT]: undefined });
  assert.equal(first!.projectId, devMesh);
  const [later] = link(store, [chat(CHAT, DEV, { worktree: PYTHILO })], { [CHAT]: undefined });
  assert.deepEqual([later!.projectId, later!.taskId], [devMesh, first!.taskId]);
});
