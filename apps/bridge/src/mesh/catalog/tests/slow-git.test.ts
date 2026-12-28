import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { SessionInfo } from "../../../../../../packages/protocol/schema";
import { projectIdentity } from "../../identity";
import { localMeshStore, resetLocalMeshStore } from "../../local-remote/local";
import { evaluateCreateTask } from "../../tasks/create-task";
import { inspectRepository, inspectRepositoryAsync, linkSessionsToProjects } from "..";

/** A Git that answers everything but the remote within its limit, as on a Mac with a load of several hundred. */
function fixture(t: TestContext) {
  const dev = mkdtempSync(join(tmpdir(), "granttap-slow-git-"));
  const prior = { path: process.env.PATH, config: process.env.GRANTTAP_CONFIG_DIR };
  process.env.GRANTTAP_CONFIG_DIR = join(dev, "config");
  resetLocalMeshStore();
  t.after(() => {
    process.env.PATH = prior.path;
    if (prior.config === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = prior.config;
    resetLocalMeshStore();
    rmSync(dev, { recursive: true, force: true });
  });
  const root = join(dev, "app"), bin = join(dev, "bin");
  mkdirSync(root); mkdirSync(bin);
  execFileSync("git", ["init", "-q", root]);
  execFileSync("git", ["-C", root, "remote", "add", "origin", "https://example.test/team/app.git"]);
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\ncase "$*" in *"remote get-url"*) exec sleep 10;; esac\nexec '${real}' "$@"\n`,
    { mode: 0o700 });
  const facts = inspectRepository(root), projectId = projectIdentity(facts.canonicalRepositoryId);
  const store = localMeshStore();
  store.upsertProject({ projectId, name: "App", canonicalRepositoryId: facts.canonicalRepositoryId, createdAt: 1 });
  store.upsertBinding({ bindingId: "app-mac", projectId, endpointId: "mac", repositoryId: facts.canonicalRepositoryId,
    displayName: "App", localPathHint: facts.root, available: true });
  return { root: facts.root, projectId, store, slow: () => { process.env.PATH = `${bin}:${prior.path}`; } };
}

test("a phone task starts in its registered folder while Git is too slow to name the repository", t => {
  const { root, projectId, slow } = fixture(t);
  slow();
  assert.equal(inspectRepository(root).unanswered, true);
  assert.deepEqual(evaluateCreateTask({ agent: "codex", cwd: root, projectId, localEndpointId: "mac" }),
    { ok: true, projectId });
  assert.equal(evaluateCreateTask({ agent: "codex", cwd: root, projectId, localEndpointId: "another-mac" }).ok, false,
    "another computer's folder is still refused");
  assert.equal(evaluateCreateTask({ agent: "codex", cwd: root, projectId: "another-project", localEndpointId: "mac" }).ok,
    false, "a Project the folder is not registered for is still refused");
});

test("a chat read while Git is too slow founds no second Mesh for its folder", async t => {
  const { root, projectId, store, slow } = fixture(t);
  slow();
  assert.equal((await inspectRepositoryAsync(root)).unanswered, true);
  const session = { sessionId: "chat-1", agent: "codex", title: "Fix the map", cwd: root, state: "working",
    startedAt: 10, lastActivityAt: 20, tokensSession: 0, tokensLastTurn: 0 } as SessionInfo;
  const link = () => linkSessionsToProjects(store, [session], "mac", inspectRepository, [], new Map())[0]!;
  assert.equal(link().projectId, undefined);
  assert.deepEqual(store.projectIds(), [projectId]);
  process.env.PATH = process.env.PATH!.split(":").slice(1).join(":");
  assert.equal(link().projectId, projectId);
  assert.deepEqual(store.projectIds(), [projectId]);
  slow();
  assert.equal(link().projectId, projectId, "a chat that has its Mesh keeps it");
  assert.equal(store.bindingForEndpoint("example.test/team/app", "mac")?.projectId, projectId);
});
