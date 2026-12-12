import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { DeviceManagementRequest } from "../../../../../packages/protocol/schema";
import { DeviceManagementRequest as RequestSchema } from "../../../../../packages/protocol/schema";
import { agentAccountsCatalogStatus, changeAgentAccount, type AccountActivity } from "../../agent-accounts/device-actions";
import { AgentAccountRefused, listAgentAccounts } from "../../agent-accounts/registry";
import { podSandbox, until } from "./support";

const idle: AccountActivity = { activeRuns: () => 0, signingIn: () => false };
const request = (fields: Partial<DeviceManagementRequest>): DeviceManagementRequest => ({ type: "device.manage",
  requestId: "r", computerId: "mac", agent: "claude", createdAt: Date.now(), action: "account-add", ...fields });
const podOf = () => agentAccountsCatalogStatus().agentAccounts[0]?.pod;

test("2026-12-12: an account added in a pod is set up there, sees only its folders and gets no host hooks", async (t) => {
  const { home, project, calls } = podSandbox(t);
  const answer = changeAgentAccount(request({ accountLabel: "Work", accountPod: { folders: [project] } }), idle);
  assert.match(answer, /^Added Claude Code · Work in a Podman pod\. It is being set up now/);
  assert.deepEqual(listAgentAccounts()[0]?.pod, { engine: "podman", folders: [project] });
  await until(() => podOf()?.phase === "ready");
  const folder = join(home, ".claude-work");
  const run = calls().find(call => call.startsWith("run --detach"))!;
  assert.match(run, /--name granttap-pod-work --label granttap\.pod=work/);
  assert.ok(run.includes(`--volume ${folder}:${folder}`), "the account's folder at its own path");
  assert.ok(run.includes(`--volume ${project}:${project}`), "the chosen folder at its own path");
  assert.match(run, /granttap-message-attachments-[0-9a-f]{24}:ro /, "attachments read-only");
  assert.ok(!run.includes(`${home}:${home}`), "never the home folder");
  assert.ok(run.includes(`--env CLAUDE_CONFIG_DIR=${folder}`));
  assert.match(run, /node:22-bookworm sleep infinity$/);
  assert.ok(calls().some(call => call.includes("curl -fsSL https://claude.ai/install.sh | bash")), "its own installer");
  assert.equal(existsSync(join(folder, "settings.json")), false, "no hooks pointing at this computer's runtime");
  assert.deepEqual(podOf(), { engine: "podman", folders: [project], phase: "ready" });
});

test("a pod is refused for a missing folder, an engine it cannot use, and on Windows-style paths", (t) => {
  const { project } = podSandbox(t);
  assert.throws(() => changeAgentAccount(request({ accountLabel: "Gone", accountPod: { folders: [join(project, "nope")] } }), idle),
    (error: Error) => error instanceof AgentAccountRefused && /is not a folder on this computer/.test(error.message));
  assert.throws(() => changeAgentAccount(request({ accountLabel: "Docker", accountPod: { folders: [project], engine: "docker" } }), idle),
    /Docker cannot run pods on this computer/);
  assert.equal(listAgentAccounts().length, 0);
  const wire = (accountPod: unknown, action = "account-add") => RequestSchema.safeParse({ type: "device.manage", requestId: "r",
    computerId: "mac", agent: "claude", action, createdAt: 1, ...(action === "account-add" ? { accountLabel: "Work" } : { account: "work" }), accountPod });
  assert.equal(wire({ folders: ["C:\\work"] }).success, false);
  assert.equal(wire({ folders: ["/a/../b"] }).success, false);
  assert.equal(wire({ folders: [] }).success, false);
  assert.equal(wire({ folders: ["/work"] }, "account-remove").success, false, "only account-add asks for a pod");
  assert.equal(wire({ folders: ["/work"] }).success, true);
});

test("a failed setup says why, a retry sets it up again, and removing the account removes its container", async (t) => {
  const { project, engines, calls } = podSandbox(t);
  const { writeFileSync } = await import("node:fs");
  const real = join(engines, "podman");
  const original = (await import("node:fs")).readFileSync(real, "utf8");
  writeFileSync(real, original.replace('  "run --detach")', '  "run --detach") echo "Error: image not known" >&2; exit 125 ;;\n  "never")'));
  changeAgentAccount(request({ accountLabel: "Home", accountPod: { folders: [project] } }), idle);
  await until(() => podOf()?.phase === "failed");
  assert.equal(podOf()?.detail, "The pod's container could not be created: Error: image not known");
  writeFileSync(real, original);
  assert.equal(changeAgentAccount(request({ action: "account-pod-retry", account: "home" }), idle),
    "Setting up the pod for Claude Code · Home again.");
  await until(() => podOf()?.phase === "ready");
  assert.match(changeAgentAccount(request({ action: "account-remove", account: "home" }), idle),
    /^Removed Claude Code · Home from GrantTap\. Its pod's container is removed\. Its folder ~\/\.claude-home stays/);
  await until(() => calls().includes("rm --force granttap-pod-home"));
  assert.throws(() => changeAgentAccount(request({ action: "account-pod-retry", account: "home" }), idle), /already removed/);
});
