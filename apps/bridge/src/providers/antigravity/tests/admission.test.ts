import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { inspectRepository } from "../../../mesh/catalog";
import { projectBindingIdentity } from "../../../mesh/identity";
import { computerId } from "../../../mesh/identity/computer";
import { localMeshStore, resetLocalMeshStore } from "../../../mesh/local-remote/local";
import { rememberGovernedProject } from "../../../policy/governed-projects";
import { antigravityRefusal } from "../admission";

const PROJECT = "project-versemora";

/** A workspace in a Mesh Project, on a computer whose setup turned Project rules on, as setup does. */
function meshWorkspace(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "granttap-antigravity-admission-"));
  const workspace = join(root, "versemora");
  mkdirSync(workspace);
  const saved = Object.fromEntries(["GRANTTAP_CONFIG_DIR", "GRANTTAP_ENGINE_ENABLED", "GRANTTAP_PROJECT_POLICY_ENABLED"]
    .map(name => [name, process.env[name]]));
  Object.assign(process.env, { GRANTTAP_CONFIG_DIR: join(root, "state"), GRANTTAP_ENGINE_ENABLED: "1",
    GRANTTAP_PROJECT_POLICY_ENABLED: "1" });
  resetLocalMeshStore();
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value == null) delete process.env[name]; else process.env[name] = value;
    }
    resetLocalMeshStore();
    rmSync(root, { recursive: true, force: true });
  });
  const repositoryId = inspectRepository(workspace).canonicalRepositoryId;
  const store = localMeshStore();
  store.upsertProject({ projectId: PROJECT, name: "versemora", repositoryRoot: workspace,
    canonicalRepositoryId: repositoryId, createdAt: 1 });
  store.upsertBinding({ bindingId: projectBindingIdentity(PROJECT, computerId(), repositoryId), projectId: PROJECT,
    endpointId: computerId(), repositoryId, displayName: "versemora", localPathHint: workspace, available: true });
  assert.equal(store.projectIdForRepository(repositoryId, computerId()), PROJECT);
  return workspace;
}

// Every task in versemora was refused on 2026-12-11: setup turns the Project rules feature on for
// every computer, and the feature being on was taken for rules this Project did not have.
test("Antigravity runs in a Mesh Project that has no rules, with the Project rules feature on", t => {
  assert.equal(antigravityRefusal(meshWorkspace(t)), undefined);
});

test("Antigravity is still refused in a Project whose rules it cannot enforce", t => {
  const workspace = meshWorkspace(t);
  rememberGovernedProject(PROJECT, 3);
  assert.match(antigravityRefusal(workspace) ?? "", /Project rules that headless Google Antigravity cannot enforce/);
});
