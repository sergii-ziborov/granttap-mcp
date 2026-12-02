import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { MeshChatFolders, MeshChatFoldersResult, MeshChatMove, Payload, type SessionInfo }
  from "../../../../../../packages/protocol/schema";
import { linkSessionsToProjects } from "../../catalog";
import { projectIdentity } from "../../identity";
import { MeshStore } from "../../store";
import { chatMeshPin, checkoutsIn, foldersWithoutMesh, moveChat, ownCheckout, readablePath } from "..";

const now = 1_800_000_000_000;
const COMPUTER = "MacBook";
const CHAT = "a1f63988-647e-4d72-9027-5166ee35695d";
const KEEPER = "6f1d6c9e-1b7e-4c55-9a43-0c2f4a0d1e11";

/** `~/dev` as it was on 2 December 2026: pythilo with no Mesh, granttap with one, a plain folder, a hidden checkout. */
function workspace(t: TestContext): { dev: string; store: MeshStore } {
  const root = mkdtempSync(join(tmpdir(), "granttap-chat-folders-"));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = join(root, "config");
  t.after(() => {
    if (previous === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const dev = join(root, "dev");
  for (const name of ["pythilo", "granttap", ".cache"]) {
    execFileSync("git", ["init", "-q", join(dev, name)]);
    execFileSync("git", ["-C", join(dev, name), "remote", "add", "origin", `https://github.com/someone/${name}.git`]);
  }
  mkdirSync(join(dev, "notes"), { recursive: true });
  return { dev, store: new MeshStore(join(root, "mesh.json"), () => now) };
}

const chat = (sessionId: string, cwd: string): SessionInfo => ({ sessionId, agent: "claude", title: "Pythilo changes",
  cwd, state: "idle", startedAt: now, lastActivityAt: now + 1_000, tokensSession: 0, tokensLastTurn: 0 });

test("a chat begun in a folder of repositories can be put in a new Mesh for one of them", async (t) => {
  const { dev, store } = workspace(t);
  const chats = [chat(CHAT, dev), chat(KEEPER, join(dev, "granttap"))];
  linkSessionsToProjects(store, chats, COMPUTER, undefined, []);
  assert.deepEqual(checkoutsIn(dev).map((item) => item.name), ["granttap", "pythilo"], "no plain or hidden folder");
  const offered = await foldersWithoutMesh(dev, store, COMPUTER);
  assert.deepEqual(offered.map((item) => item.name), ["pythilo"], "granttap already has its Mesh");

  const pythilo = projectIdentity("github.com/someone/pythilo");
  const moved = moveChat({ agent: "claude", sessionId: CHAT, folder: offered[0]!.path }, store, () => chats, now,
    () => COMPUTER);
  assert.deepEqual(moved, { projectId: pythilo });
  assert.equal(store.project(pythilo)?.name, "pythilo");
  assert.equal(store.projectIdForRepository("github.com/someone/pythilo", COMPUTER), pythilo, "the checkout is bound to it");
  assert.equal(chatMeshPin("claude", CHAT), pythilo);
  const [linked] = linkSessionsToProjects(store, [chats[0]!], COMPUTER, undefined, []);
  assert.equal(linked!.projectId, pythilo, "the catalog files the chat there");
  assert.deepEqual(await foldersWithoutMesh(dev, store, COMPUTER), [], "a Mesh made is no longer offered");
});

test("a chat is offered a new Mesh for the checkout it works in, wherever its folder is", async (t) => {
  const { dev, store } = workspace(t);
  const inside = chat(CHAT, join(dev, "pythilo"));
  const notes = { ...chat(KEEPER, join(dev, "notes")), worktree: join(dev, "pythilo") };
  const chats = [inside, notes];
  for (const item of chats) {
    const offered = await foldersWithoutMesh(item.cwd!, store, COMPUTER, undefined, ownCheckout(item));
    assert.equal(offered[0]?.name, "pythilo", `${item.cwd} offers its own checkout first`);
  }
  assert.equal(ownCheckout(chat(CHAT, dev)), undefined, "a plain folder is no checkout");
  const pythilo = projectIdentity("github.com/someone/pythilo");
  const own = realpathSync(join(dev, "pythilo"));
  assert.deepEqual(moveChat({ agent: "claude", sessionId: KEEPER, folder: own }, store, () => chats, now, () => COMPUTER),
    { projectId: pythilo });
  assert.deepEqual(moveChat({ agent: "claude", sessionId: CHAT, folder: own }, store, () => chats, now, () => COMPUTER),
    { projectId: pythilo }, "the second chat goes to the Mesh the first one made");
  assert.equal(moveChat({ agent: "claude", sessionId: KEEPER, folder: join(dev, "granttap") }, store, () => chats, now,
    () => COMPUTER).reason, "unknown-folder", "a checkout beside neither folder is not taken");
  assert.deepEqual(await foldersWithoutMesh(notes.cwd!, store, COMPUTER, undefined, ownCheckout(notes)), []);
});

test("only a checkout right in the chat's own folder is taken", (t) => {
  const { dev, store } = workspace(t);
  const chats = [chat(CHAT, dev)];
  const refused = (folder: string) => moveChat({ agent: "claude", sessionId: CHAT, folder }, store, () => chats, now,
    () => COMPUTER).reason;
  assert.equal(refused(join(dev, "notes")), "unknown-folder", "no checkout");
  assert.equal(refused(join(dev, "pythilo", "src")), "unknown-folder", "deeper than the chat's folder");
  assert.equal(refused(tmpdir()), "unknown-folder", "somewhere else");
  assert.equal(moveChat({ agent: "codex", sessionId: CHAT, folder: join(dev, "pythilo") }, store, () => chats, now,
    () => COMPUTER).reason, "unknown-chat");
  assert.equal(chatMeshPin("claude", CHAT), undefined);
  assert.equal(store.project(projectIdentity("github.com/someone/pythilo")), undefined, "nothing made for a refusal");
});

test("the folder list and a move by folder are strict, and the home folder reads as ~", () => {
  const ask = { type: "mesh.chat.folders", requestId: "folders-1", endpointId: COMPUTER, agent: "claude", sessionId: CHAT,
    createdAt: now };
  assert.ok(MeshChatFolders.safeParse(ask).success && Payload.safeParse(ask).success);
  const answer = { type: "mesh.chat.folders.result", requestId: "folders-1", endpointId: COMPUTER, sessionId: CHAT,
    folder: "~/dev", folders: [{ path: "/Users/someone/dev/pythilo", name: "pythilo" }], checkedAt: now };
  assert.ok(MeshChatFoldersResult.safeParse(answer).success && Payload.safeParse(answer).success);
  assert.ok(!MeshChatFoldersResult.safeParse({ ...answer, folders: [{ path: "a\nb", name: "x" }] }).success);
  const move = { type: "mesh.chat.move", requestId: "move-1", endpointId: COMPUTER, agent: "claude", sessionId: CHAT,
    folder: "/Users/someone/dev/pythilo", createdAt: now };
  assert.ok(MeshChatMove.safeParse(move).success);
  assert.ok(!MeshChatMove.safeParse({ ...move, folder: undefined }).success, "a move names a Mesh or a folder");
  assert.equal(readablePath("/Users/someone/dev", "/Users/someone"), "~/dev");
  assert.equal(readablePath("/Users/someone", "/Users/someone"), "~");
  assert.equal(readablePath("/srv/dev", "/Users/someone"), "/srv/dev");
});
