import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { MeshChatMove, MeshChatMoveResult, Payload, type SessionInfo } from "../../../../../../packages/protocol/schema";
import { linkSessionsToProjects, type RepositoryFacts } from "../../catalog";
import { projectIdentity } from "../../identity";
import { MeshStore } from "../../store";
import { chatMeshPin, moveChat } from "..";

const now = 1_800_000_000_000;
const COMPUTER = "MacBook";
const GRANTTAP = { root: "/Users/someone/dev/granttap", id: "github.com/someone/granttap" };
const PYTHILO = { root: "/Users/someone/dev/pythilo", id: "github.com/someone/pythilo" };
const CHAT = "6f1d6c9e-1b7e-4c55-9a43-0c2f4a0d1e11";
const NEIGHBOUR = "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";
const LEARN = "5e4d3c2b-1a09-4f8e-8d7c-6b5a49382716";

function freshStore(t: TestContext): { store: MeshStore; tick: () => void } {
  const root = mkdtempSync(join(tmpdir(), "granttap-chat-move-"));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = join(root, "config");
  t.after(() => {
    if (previous === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  let at = now;
  return { store: new MeshStore(join(root, "mesh.json"), () => at), tick: () => { at += 60_000; } };
}

function inspect(cwd: string): RepositoryFacts {
  const repository = [GRANTTAP, PYTHILO].find((item) => cwd.startsWith(item.root));
  return repository
    ? { root: repository.root, canonicalRepositoryId: repository.id, worktree: repository.root, revision: "a".repeat(40) }
    : { root: cwd, canonicalRepositoryId: `local:${cwd}` };
}

function chat(sessionId: string, agent: string, cwd: string): SessionInfo {
  return { sessionId, agent, title: `Work ${sessionId.slice(0, 4)}`, cwd, state: "idle", startedAt: now,
    lastActivityAt: now + 1_000, tokensSession: 0, tokensLastTurn: 0 };
}

const chats = [chat(CHAT, "claude", GRANTTAP.root), chat(NEIGHBOUR, "codex", GRANTTAP.root), chat(LEARN, "codex", PYTHILO.root)];
const link = (store: MeshStore) => linkSessionsToProjects(store, chats, COMPUTER, inspect, []);
const projectOf = (linked: SessionInfo[], id: string) => linked.find((item) => item.sessionId === id)?.projectId;

test("a chat put in another Mesh goes there alone: its repository and the other chats in it stay", (t) => {
  const { store, tick } = freshStore(t);
  const granttap = projectIdentity(GRANTTAP.id), pythilo = projectIdentity(PYTHILO.id);
  const first = link(store);
  assert.equal(projectOf(first, CHAT), granttap);
  const home = first.find((item) => item.sessionId === CHAT)!.taskId;

  assert.deepEqual(moveChat({ agent: "claude", sessionId: CHAT, projectId: pythilo }, store, () => chats, now), { projectId: pythilo });
  assert.equal(chatMeshPin("claude", CHAT), pythilo);
  tick();
  const moved = link(store);
  assert.deepEqual([projectOf(moved, CHAT), projectOf(moved, NEIGHBOUR), projectOf(moved, LEARN)], [pythilo, granttap, pythilo]);
  const execution = store.snapshot(pythilo)!.executions.find((item) => item.sessionId === CHAT)!;
  assert.equal(execution.repositoryId, PYTHILO.id, "filed on the chosen Mesh's repository, so the phone keeps it there");
  assert.equal(execution.workspace, GRANTTAP.root);
  assert.equal(store.projectIdForRepository(GRANTTAP.id, COMPUTER), granttap, "the folder's repository keeps its Mesh");
  assert.ok(!(store.snapshot(pythilo)!.bindings ?? []).some((binding) => binding.repositoryId === GRANTTAP.id));
  tick();
  assert.equal(projectOf(link(store), CHAT), pythilo, "the choice holds on every reading");

  assert.deepEqual(moveChat({ agent: "claude", sessionId: CHAT, projectId: granttap }, store, () => chats, now + 1),
    { projectId: granttap });
  tick();
  const back = link(store).find((item) => item.sessionId === CHAT)!;
  assert.deepEqual([back.projectId, back.taskId], [granttap, home], "taken home, it is the Task it was before");
  assert.equal(store.taskForExecution(COMPUTER, "claude", CHAT), home);
});

test("a Mesh this computer does not hold, or a chat that does not run here, is refused", (t) => {
  const { store } = freshStore(t);
  link(store);
  assert.equal(moveChat({ agent: "claude", sessionId: CHAT, projectId: "no-such-mesh" }, store, () => chats).reason,
    "unknown-mesh");
  assert.equal(moveChat({ agent: "codex", sessionId: CHAT, projectId: projectIdentity(PYTHILO.id) }, store, () => chats).reason,
    "unknown-chat", "the same id under another agent is another chat");
  assert.equal(chatMeshPin("claude", CHAT), undefined);
});

test("the request and its answer are strict, and an answer's refusal always names its reason", () => {
  const request = { type: "mesh.chat.move", requestId: "move-1", endpointId: COMPUTER, agent: "codex", sessionId: LEARN,
    projectId: "project-1", createdAt: now };
  assert.ok(MeshChatMove.safeParse(request).success);
  assert.ok(Payload.safeParse(request).success);
  assert.ok(!MeshChatMove.safeParse({ ...request, agent: "gemini" }).success);
  assert.ok(!MeshChatMove.safeParse({ ...request, folder: "/tmp" }).success);
  const answer = { type: "mesh.chat.move.result", requestId: "move-1", endpointId: COMPUTER, sessionId: LEARN,
    projectId: "project-1", ok: true, checkedAt: now };
  assert.ok(MeshChatMoveResult.safeParse(answer).success);
  assert.ok(!MeshChatMoveResult.safeParse({ ...answer, ok: false }).success);
  assert.ok(MeshChatMoveResult.safeParse({ ...answer, ok: false, reason: "unknown-mesh" }).success);
});
