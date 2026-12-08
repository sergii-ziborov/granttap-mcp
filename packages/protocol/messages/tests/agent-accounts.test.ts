import assert from "node:assert/strict";
import test from "node:test";
import {
  DeviceManagementRequest, DeviceManagementResult, Payload, SessionInfo, SessionsStatus, UserMessage,
} from "../../schema";

const base = { type: "device.manage", requestId: "accounts", computerId: "mac", createdAt: 1_000 } as const;
const accepted = (value: object) => DeviceManagementRequest.safeParse(value).success;

test("account-add names a label for Claude Code and nothing else names one", () => {
  assert.equal(accepted({ ...base, action: "account-add", agent: "claude", accountLabel: "  Работа  " }), true);
  assert.equal(DeviceManagementRequest.parse({ ...base, action: "account-add", agent: "claude", accountLabel: " Work " })
    .accountLabel, "Work", "the label is trimmed");
  for (const value of [
    { ...base, action: "account-add", agent: "claude" },
    { ...base, action: "account-add", agent: "codex", accountLabel: "Work" },
    { ...base, action: "account-add", accountLabel: "Work" },
    { ...base, action: "account-add", agent: "claude", accountLabel: "   " },
    { ...base, action: "account-add", agent: "claude", accountLabel: "x".repeat(41) },
    { ...base, action: "account-add", agent: "claude", accountLabel: "Work\nHome" },
    { ...base, action: "account-add", agent: "claude", accountLabel: "Work", account: "work" },
    { type: "device.manage", requestId: "no-computer", createdAt: 1_000, action: "account-add", agent: "claude", accountLabel: "Work" },
    { ...base, action: "provider-login", agent: "claude", accountLabel: "Work" },
    { ...base, action: "status", accountLabel: "Work" },
  ]) assert.equal(accepted(value), false, JSON.stringify(value));
});

test("an account is named only by sign-in, its code and cancel, and account-remove, where it is required", () => {
  assert.equal(accepted({ ...base, action: "account-remove", agent: "claude", account: "work" }), true);
  assert.equal(accepted({ ...base, action: "provider-login", agent: "claude", account: "work" }), true);
  assert.equal(accepted({ ...base, action: "provider-login-code", agent: "claude", account: "work",
    operationId: "flow", code: "once" }), true);
  assert.equal(accepted({ ...base, action: "provider-login-cancel", agent: "claude", account: "account-2",
    operationId: "flow" }), true);
  assert.equal(accepted({ ...base, action: "provider-login", agent: "claude" }), true, "the default account is unchanged");
  for (const value of [
    { ...base, action: "account-remove", agent: "claude" },
    { ...base, action: "account-remove", account: "work" },
    { ...base, action: "provider-login", agent: "codex", account: "work" },
    { ...base, action: "provider-update", agent: "claude", account: "work" },
    { ...base, action: "provider-restart", agent: "claude", account: "work" },
    { ...base, action: "status", account: "work" },
    { ...base, action: "clear-cache", account: "work" },
    { ...base, action: "provider-login", agent: "claude", account: "Work" },
    { ...base, action: "provider-login", agent: "claude", account: "-work" },
    { ...base, action: "provider-login", agent: "claude", account: "a".repeat(33) },
  ]) assert.equal(accepted(value), false, JSON.stringify(value));
});

test("a result lists accounts and says which account a sign-in is for", () => {
  const snapshot = { computerId: "mac", computerName: "Mac", observedAt: 1, runtimeVersion: "0.8.240",
    runtimeEpoch: "epoch", automaticUpdatesEnabled: true, runtimeUpdateSupported: false, runtimeRestartSupported: false,
    cache: [], providers: [], accounts: [{ id: "work", agent: "claude", label: "Work", authentication: "signed-out",
      activeRequests: 0, createdAt: 1 }] };
  const result = { type: "device.manage.result", requestId: "r", computerId: "mac", action: "account-add",
    agent: "claude", phase: "completed", message: "Added.", createdAt: 1, snapshot,
    login: { operationId: "flow", agent: "claude", phase: "starting", expiresAt: 2, message: "…", account: "work" } };
  assert.deepEqual(Payload.parse(result), result);
  assert.equal(DeviceManagementResult.safeParse({ ...result, snapshot: { ...snapshot,
    accounts: Array.from({ length: 9 }, (_, index) => ({ ...snapshot.accounts[0], id: `a${index}` })) } }).success, false);
  assert.equal(DeviceManagementResult.safeParse({ ...result, snapshot: { ...snapshot,
    accounts: [{ ...snapshot.accounts[0], agent: "codex" }] } }).success, false);
});

test("the catalog tags account chats and lists the accounts; a new chat can name one", () => {
  const chat = { sessionId: "c1", agent: "claude", account: "work", accountLabel: "Work", state: "idle",
    startedAt: 1, lastActivityAt: 1, tokensSession: 0, tokensLastTurn: 0 };
  assert.deepEqual(SessionInfo.parse(chat), chat);
  assert.equal(SessionInfo.safeParse({ ...chat, account: "Work" }).success, false);
  const status = { type: "sessions.status", machine: "Mac", sessions: [chat], generatedAt: 1,
    agentAccounts: [{ id: "work", agent: "claude", label: "Work", authentication: "unknown" }] };
  assert.deepEqual(SessionsStatus.parse(status), status);
  assert.equal(SessionsStatus.safeParse({ ...status, agentAccounts: [{ ...status.agentAccounts[0],
    authentication: "not-installed" }] }).success, false);
  const message = { type: "user.message", text: "hi", agent: "claude", account: "work", createdAt: 1 };
  assert.deepEqual(UserMessage.parse(message), message);
  assert.equal(UserMessage.safeParse({ ...message, account: "../work" }).success, false);
});
