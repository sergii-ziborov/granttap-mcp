import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { handleConfigurationCommand } from "..";
import { registerPendingApproval, resolvedApprovalDecision } from "../../approvals/state";
import { currentInstanceEpoch } from "../../host/instance-epoch";
import type { RelayClient } from "../../../../../packages/core/relay-client";
import type { ApprovalRequest, ConfigSet, Payload } from "../../../../../packages/protocol/schema";

function isolated(t: TestContext): void {
  const dir = mkdtempSync(join(tmpdir(), "granttap-approval-release-"));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = dir;
  t.after(() => { if (previous == null) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = previous; rmSync(dir, { recursive: true }); });
}

function pending(requestId: string, command: string, now: number): ApprovalRequest {
  const request: ApprovalRequest = { type: "approval.request", requestId, sessionId: "chat",
    projectId: "project", agent: "claude", kind: "permission", tool: "Bash", title: command,
    command, risk: "medium", createdAt: now };
  registerPendingApproval(request, now);
  return request;
}

function phone(): { client: RelayClient; sent: Payload[] } {
  const sent: Payload[] = [];
  return { sent, client: { send: async (payload: Payload) => { sent.push(payload); } } as unknown as RelayClient };
}

function rule(level: "full" | "except_push", requestId: string | undefined, now: number): ConfigSet {
  return { type: "config.set", operationId: `rule-${requestId ?? "none"}-${level}`, instanceEpoch: currentInstanceEpoch(),
    expiresAt: now + 60_000, createdAt: now, autoAcceptSession: { sessionId: "chat", level,
      authorizeProjectAsk: true, ...(requestId ? { approvalRequestId: requestId } : {}) } };
}

// 2026-12-07 20:17: Full auto was turned on from a waiting `git log` request.
// Later calls ran by themselves, but that request stayed on the phone.
test("Auto allow chosen from a waiting request answers that request too", async t => {
  isolated(t);
  const now = Date.now();
  pending("git-log", "git log --all --oneline -i --grep=podman", now);
  const { client, sent } = phone();
  await handleConfigurationCommand(client, rule("full", "git-log", now));
  const decision = resolvedApprovalDecision("git-log", "chat");
  assert.equal(decision?.decision, "allow");
  assert.equal(decision?.decidedBy, "auto");
  assert.deepEqual(sent.map(item => item.type), ["approval.resolved", "config.command.result"]);
  assert.equal((sent[1] as { ok?: boolean }).ok, true);
});

test("a rule that does not cover the waiting action leaves it to the person", async t => {
  isolated(t);
  const now = Date.now();
  pending("push", "git push --force origin main", now);
  const { client, sent } = phone();
  await handleConfigurationCommand(client, rule("except_push", "push", now));
  assert.equal(resolvedApprovalDecision("push", "chat"), null);
  assert.deepEqual(sent.map(item => item.type), ["config.command.result"]);
});

test("a rule set without naming a request answers nothing already waiting", async t => {
  isolated(t);
  const now = Date.now();
  pending("waiting", "ls", now);
  const { client } = phone();
  await handleConfigurationCommand(client, rule("full", undefined, now));
  assert.equal(resolvedApprovalDecision("waiting", "chat"), null);
});
