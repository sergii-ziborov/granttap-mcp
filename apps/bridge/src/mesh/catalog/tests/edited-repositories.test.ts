import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { parseCodexFile } from "../../../sessions/scan/codex/parse";
import { canonicalRepositoryIdentity, projectIdentity } from "../../identity";
import { MeshStore } from "../../store";
import { meshStorePath, resetLocalMeshStore } from "../../local-remote/local";
import { evaluateCreateTask } from "../../tasks/create-task";
import { rememberExecutionPolicy } from "../../runtime/execution-policy";
import { waitFor } from "../../../../../../tests/support/forwarding-relay";
import { currentInstanceEpoch } from "../../../host/instance-epoch";
import { handleTaskCreate } from "../../../monitor/handlers/task-create";
import { inspectRepository, linkSessionsToProjects } from "..";

function fixture(t: TestContext) {
  const dev = mkdtempSync(join(tmpdir(), "granttap-edited-repositories-"));
  const config = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = join(dev, "config");
  resetLocalMeshStore();
  t.after(() => {
    resetLocalMeshStore();
    if (config === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = config;
    rmSync(dev, { recursive: true, force: true });
  });
  const repos = ["lean-playground", "hostwatch", "failed"].map(name => {
    const root = join(dev, name);
    mkdirSync(root);
    execFileSync("git", ["init", "-q", root]);
    execFileSync("git", ["-C", root, "remote", "add", "origin", `https://example.test/team/${name}.git`]);
    return root;
  });
  const rollout = join(dev, "rollout.jsonl");
  writeFileSync(rollout, [
    { type: "session_meta", payload: { id: "catalog-session", cwd: dev } },
    { type: "event_msg", payload: { type: "user_message", message: "Make the edits" } },
  ].map(row => JSON.stringify(row) + "\n").join(""));
  let now = 1_800_000_000_000;
  const store = new MeshStore(meshStorePath(), () => now++);
  const link = () => linkSessionsToProjects(store, [parseCodexFile(rollout)!.session],
    "mac", inspectRepository, [], new Map())[0]!;
  const edit = (path: string, status = "completed") => appendFileSync(rollout, JSON.stringify({
    type: "event_msg", payload: { type: "item_completed", item: { type: "FileChange", status,
      id: path, changes: { [path]: { type: "update", unified_diff: "-before\n+after" } } } },
  }) + "\n");
  const pad = () => appendFileSync(rollout, JSON.stringify({ type: "response_item",
    payload: { type: "function_call_output", output: "x".repeat(1500 * 1024) } }) + "\n");
  return { dev, repos, store, link, edit, pad };
}

test("a checkout edited after launch appears in the catalog without replacing the Task", (t) => {
  const { dev, repos: [lean], link, edit, store } = fixture(t);
  const started = link();
  edit(join(lean!, "Lesson.swift"));
  const updated = link();
  assert.equal(updated.cwd, dev);
  assert.equal(updated.projectId, started.projectId);
  assert.equal(updated.taskId, started.taskId);
  assert.equal(updated.worktree, inspectRepository(lean!).worktree);
  const repository = "example.test/team/lean-playground";
  assert.deepEqual(store.snapshot(started.projectId!)?.executions[0]?.observedRepositoryIds, [repository]);
  assert.equal(store.projectIdForRepository(repository, "mac"), projectIdentity(repository));
});

test("successful edits between summary windows keep every verified checkout and exclude failed edits", (t) => {
  const { repos: [lean, hostwatch, failed], link, edit, pad, store } = fixture(t);
  const started = link();
  pad();
  edit(join(lean!, "Lesson.swift"));
  edit(join(hostwatch!, "Overview.swift"));
  edit(join(failed!, "Never.swift"), "failed");
  pad();
  const updated = link();
  assert.equal(updated.taskId, started.taskId);
  assert.equal(updated.worktree, undefined);
  assert.deepEqual(store.snapshot(started.projectId!)?.executions[0]?.observedRepositoryIds,
    ["example.test/team/hostwatch", "example.test/team/lean-playground"]);
});

test("a workspace chat creates startable repository Meshes for every checkout it edited", (t) => {
  const { dev, repos: [lean, hostwatch, failed], link, edit, store } = fixture(t);
  const original = link();
  edit(join(lean!, "Lesson.swift"));
  edit(join(hostwatch!, "Overview.swift"));
  edit(join(failed!, "Never.swift"), "failed");
  assert.equal(link().taskId, original.taskId);
  assert.equal(link().taskId, original.taskId);

  for (const folder of [lean!, hostwatch!]) {
    const repository = inspectRepository(folder);
    const projectId = projectIdentity(repository.canonicalRepositoryId);
    assert.equal(store.projectIds().filter(id => id === projectId).length, 1);
    const home = store.snapshot(projectId);
    assert.equal(home?.project.repositoryRoot, repository.root);
    assert.equal(home?.tasks.length, 0);
    assert.ok(home?.bindings?.some(binding => binding.projectId === projectId
      && binding.localPathHint === repository.root && binding.endpointId === "mac" && binding.available));
    assert.deepEqual(evaluateCreateTask({ agent: "codex", projectId, localEndpointId: "mac",
      cwd: repository.root }), { ok: true, projectId });
    assert.equal(evaluateCreateTask({ agent: "codex", projectId, localEndpointId: "mac", cwd: dev }).ok, false);
  }
  const failedId = projectIdentity(inspectRepository(failed!).canonicalRepositoryId);
  assert.equal(store.project(failedId), undefined);
});

test("a repository already listed for another computer gets a startable binding on this Mac", (t) => {
  const { repos: [lean, hostwatch], link, edit, store } = fixture(t);
  const repo = inspectRepository(lean!);
  const projectId = "existing-repository-mesh";
  store.upsertProject({ projectId, name: "Lean Playground", canonicalRepositoryId: repo.canonicalRepositoryId,
    createdAt: 1 });
  store.upsertBinding({ bindingId: "pc-checkout", projectId, endpointId: "pc",
    repositoryId: repo.canonicalRepositoryId, displayName: "Lean Playground", localPathHint: "/pc/app", available: true });
  link();
  edit(join(lean!, "Lesson.swift"));
  edit(join(hostwatch!, "Overview.swift"));
  link();

  assert.equal(store.bindingForEndpoint(repo.canonicalRepositoryId, "mac")?.projectId, projectId);
  assert.equal(store.bindingForEndpoint(repo.canonicalRepositoryId, "pc")?.localPathHint, "/pc/app");
  assert.deepEqual(evaluateCreateTask({ agent: "codex", projectId, localEndpointId: "mac",
    cwd: repo.root }), { ok: true, projectId });
});

test("creating a new task from a discovered repository launches Codex in that checkout", async (t) => {
  const { dev, repos: [lean, hostwatch], link, edit } = fixture(t);
  const launchLog = join(dev, "launched-cwd");
  const binary = join(dev, "fixture-codex");
  const previousBinary = process.env.GRANTTAP_CODEX_BIN;
  const previousId = process.env.GRANTTAP_COMPUTER_ID;
  process.env.GRANTTAP_CODEX_BIN = binary;
  process.env.GRANTTAP_COMPUTER_ID = "mac";
  t.after(() => {
    if (previousBinary === undefined) delete process.env.GRANTTAP_CODEX_BIN;
    else process.env.GRANTTAP_CODEX_BIN = previousBinary;
    if (previousId === undefined) delete process.env.GRANTTAP_COMPUTER_ID;
    else process.env.GRANTTAP_COMPUTER_ID = previousId;
  });
  writeFileSync(binary, [
    "#!/usr/bin/env node",
    `require("node:fs").writeFileSync(${JSON.stringify(launchLog)}, process.cwd());`,
    'console.log(JSON.stringify({ type: "thread.started", thread_id: "created-in-checkout" }));',
    'console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Started" } }));',
    "",
  ].join("\n"), { mode: 0o755 });

  const original = link();
  edit(join(lean!, "Lesson.swift"));
  edit(join(hostwatch!, "Overview.swift"));
  assert.equal(link().taskId, original.taskId);
  const target = inspectRepository(lean!);
  const relay = { room: "fixture-room", isConnected: true, async send() {} };
  const result = await handleTaskCreate(relay as never, {
    type: "project.task.create", instanceEpoch: currentInstanceEpoch(), operationId: "create-in-lean",
    agent: "codex", createdAt: Date.now(), cwd: target.root, projectId: projectIdentity(target.canonicalRepositoryId),
    text: "Check the lesson",
  });
  assert.deepEqual(result, { status: "accepted" });
  await waitFor(() => existsSync(launchLog), 10_000);
  assert.equal(readFileSync(launchLog, "utf8"), target.root);
});

test("retrying a task from a stale folder binding repairs the verified Git checkout", async t => {
  const { repos: [lean, other], link, store } = fixture(t);
  const original = link();
  const repo = inspectRepository(lean!);
  const legacyId = canonicalRepositoryIdentity(undefined, repo.root);
  const legacy = { bindingId: "legacy-checkout", projectId: original.projectId!, endpointId: "mac",
    repositoryId: legacyId, displayName: "Lean Playground", localPathHint: repo.root, available: true };
  store.upsertBinding(legacy);
  for (const root of [repo.root, other!]) {
    execFileSync("git", ["-C", root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test",
      "commit", "--allow-empty", "-qm", "Initial checkout"]);
  }
  const request = { agent: "claude", projectId: legacy.projectId, localEndpointId: "mac", cwd: repo.root };
  assert.equal(evaluateCreateTask({ ...request, cwd: other! }).ok, false,
    "a neighboring repository not advertised by this Project is still refused");
  assert.equal(evaluateCreateTask({ ...request, localEndpointId: "another-mac" }).ok, false,
    "another computer does not own this folder binding");
  const projectId = projectIdentity(repo.canonicalRepositoryId);
  assert.equal(store.bindingForEndpoint(repo.canonicalRepositoryId, "mac"), undefined);
  rememberExecutionPolicy(legacy.projectId, { mode: "pinned", targetEndpointId: "another-mac",
    revision: 1, hostGrantStatus: "pending", offlineBehavior: "reject" }, "mac");
  assert.equal(evaluateCreateTask(request).ok, false, "repair cannot bypass the old Project's pinned host");
  assert.equal(store.bindingForEndpoint(repo.canonicalRepositoryId, "mac"), undefined);
  rememberExecutionPolicy(legacy.projectId, undefined, "mac");

  assert.deepEqual(evaluateCreateTask(request), { ok: true, projectId });
  assert.deepEqual(evaluateCreateTask(request), { ok: true, projectId }, "a retry uses the same repository Mesh");
  const binding = store.bindingForEndpoint(repo.canonicalRepositoryId, "mac");
  assert.equal(binding?.projectId, projectId);
  assert.equal(binding?.localPathHint, repo.root);
  assert.equal(binding?.revision, inspectRepository(repo.root).revision);
  assert.equal(store.task(original.taskId!)?.projectId, original.projectId, "the old Task keeps its history");

  const log = join(repo.root, "fixture-launch-cwd");
  const agent = join(repo.root, "fixture-claude");
  writeFileSync(agent, [
    "#!/usr/bin/env node",
    // A provider probe runs the same file from another folder, so every launch adds a line of its own.
    `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.cwd() + "\\n");`,
    'console.log(JSON.stringify({ result: "Started", session_id: "claude-in-checkout" }));',
    "",
  ].join("\n"), { mode: 0o755 });
  const env = { claude: process.env.GRANTTAP_CLAUDE_BIN, endpoint: process.env.GRANTTAP_COMPUTER_ID };
  process.env.GRANTTAP_CLAUDE_BIN = agent;
  process.env.GRANTTAP_COMPUTER_ID = "mac";
  t.after(() => {
    if (env.claude === undefined) delete process.env.GRANTTAP_CLAUDE_BIN;
    else process.env.GRANTTAP_CLAUDE_BIN = env.claude;
    if (env.endpoint === undefined) delete process.env.GRANTTAP_COMPUTER_ID;
    else process.env.GRANTTAP_COMPUTER_ID = env.endpoint;
  });
  const relay = { room: "fixture-room", isConnected: true, async send() {} };
  assert.deepEqual(await handleTaskCreate(relay as never, {
    type: "project.task.create", instanceEpoch: currentInstanceEpoch(), operationId: "repair-and-launch-claude",
    agent: "claude", createdAt: Date.now(), cwd: repo.root, projectId: legacy.projectId, text: "Check the lesson",
  }), { status: "accepted" });
  await waitFor(() => {
    try { return readFileSync(log, "utf8").split("\n").includes(repo.root); } catch { return false; }
  }, 5_000);
});
