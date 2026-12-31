import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { MeshSnapshot, SessionInfo } from "../../../../../../../packages/protocol/schema";
import { localMeshStore, resetLocalMeshStore } from "../../../local-remote/local";
import { evaluateCreateTask } from "../../../tasks/create-task";
import { linkSessionsToProjects, prepareMonitorSessionInspection } from "../..";
import { folderGone, readFolderPresence } from "..";

function fixture(t: TestContext) {
  const dev = realpathSync(mkdtempSync(join(tmpdir(), "granttap-folder-presence-")));
  const prior = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = join(dev, "config");
  resetLocalMeshStore();
  t.after(() => {
    if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = prior;
    resetLocalMeshStore();
    rmSync(dev, { recursive: true, force: true });
  });
  const store = localMeshStore();
  const chat = (cwd: string, sessionId: string) => ({ sessionId, agent: "codex", title: `Work in ${sessionId}`, cwd,
    state: "idle", startedAt: 10, lastActivityAt: 20, tokensSession: 0, tokensLastTurn: 0 }) as SessionInfo;
  /** One reading of the monitor: it asks about every folder offered, then files the chats. */
  const read = async (sessions: SessionInfo[]) => {
    const offered = store.endpointBindings("mac").flatMap(item => item.localPathHint ?? []);
    const inspection = await prepareMonitorSessionInspection(sessions, true, offered);
    return linkSessionsToProjects(store, sessions, "mac", inspection, [], new Map());
  };
  const offered = (path: string) => store.endpointBindings("mac").find(item => item.localPathHint === path)?.available;
  return { dev, store, chat, read, offered };
}

test("a deleted folder is no longer offered, its Mesh keeps the chat, and it is offered again when it is back", async t => {
  const { dev, store, chat, read, offered } = fixture(t);
  const folder = join(dev, "playground");
  mkdirSync(folder);
  execFileSync("git", ["init", "-q", folder]);
  const session = chat(folder, "chat-1");
  const { projectId } = (await read([session]))[0]!;
  assert.ok(projectId);
  const create = () => evaluateCreateTask({ agent: "codex", cwd: folder, projectId, localEndpointId: "mac" });
  assert.deepEqual([offered(folder), create()], [true, { ok: true, projectId }]);

  renameSync(folder, `${folder}-away`);
  const refused = create();
  assert.equal(refused.ok ? "" : refused.reason, "unknown_workspace", "refused before the next reading as well");
  for (let reading = 0; reading < 2; reading++) {
    assert.equal((await read([session]))[0]!.projectId, projectId);
    assert.equal(offered(folder), false, "a chat that worked there does not bring the folder back");
  }
  await read([]);
  assert.equal(offered(folder), false);
  assert.deepEqual(store.projectIds(), [projectId]);
  assert.equal(store.snapshot(projectId)?.tasks.length, 1);

  renameSync(`${folder}-away`, folder);
  await read([]);
  assert.deepEqual([offered(folder), create()], [true, { ok: true, projectId }]);
});

test("a chat in a folder that is already gone founds no Mesh", async t => {
  const { dev, store, chat, read } = fixture(t);
  assert.equal((await read([chat(join(dev, "never-there"), "chat-2")]))[0]!.projectId, undefined);
  assert.deepEqual(store.projectIds(), []);
});

test("another computer's old copy does not bring a gone folder back", async t => {
  const { dev, store, chat, read, offered } = fixture(t);
  const folder = join(dev, "notes");
  mkdirSync(folder);
  const projectId = (await read([chat(folder, "chat-3")]))[0]!.projectId!;
  const copy = store.snapshot(projectId)!;
  rmSync(folder, { recursive: true });
  await read([]);
  store.mergeSnapshot({ ...copy, publisherEndpointId: "other-mac" } as MeshSnapshot);
  assert.equal(offered(folder), false);
  store.mergeSnapshot({ ...copy, publisherEndpointId: "mac" } as MeshSnapshot);
  assert.equal(offered(folder), true, "its own computer's word is taken");
});

test("only what the system calls missing counts as gone", async t => {
  const { dev } = fixture(t);
  const file = join(dev, "file");
  writeFileSync(file, "");
  assert.deepEqual([folderGone(dev), folderGone(file), folderGone(join(dev, "none")), folderGone(join(file, "in"))],
    [false, true, true, true]);
  // The answers come in the order the disk gives them.
  assert.deepEqual(Object.fromEntries(await readFolderPresence([dev, dev, file, join(dev, "none")])),
    { [dev]: true, [file]: false, [join(dev, "none")]: false });
  assert.equal(folderGone(`${dev}\0`), false, "a folder that cannot be asked about is left as it was");
});
