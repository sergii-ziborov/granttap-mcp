import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { DeviceManagementRequest } from "../../../../../packages/protocol/schema";
import { AgentAccountRefused, listAgentAccounts } from "../registry";
import {
  agentAccountsCatalogStatus, agentAccountStates, changeAgentAccount, type AccountActivity,
} from "../device-actions";
import { forgetAccountAuthentication } from "../authentication";
import { accountSandbox, fakeClaude, useEnvironment } from "./support";

const idle: AccountActivity = { activeRuns: () => 0, signingIn: () => false };
const request = (fields: Partial<DeviceManagementRequest>): DeviceManagementRequest => ({ type: "device.manage",
  requestId: "r", computerId: "mac", agent: "claude", createdAt: Date.now(), action: "account-add", ...fields });
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

test("adding an account installs GrantTap's hooks and MCP server into its folder, and nothing else", (t) => {
  const { home, config } = accountSandbox(t);
  assert.equal(changeAgentAccount(request({ accountLabel: "Work" }), idle), "Added Claude Code · Work. Sign in to use it.");
  const folder = join(home, ".claude-work");
  const settings = json(join(folder, "settings.json"));
  const approval = settings.hooks.PreToolUse.flatMap((entry: any) => entry.hooks).map((hook: any) => hook.command);
  assert.equal(approval.length, 1);
  assert.match(approval[0], /bin[\\/]granttap-mcp\.mjs" internal hook claude$/);
  assert.match(settings.hooks.PreToolUse[0].matcher, /Bash/);
  assert.match(settings.hooks.UserPromptSubmit[0].hooks[0].command, /internal hook claude-prompt$/);
  assert.equal(settings.statusLine, undefined, "the status line reports the default account's usage; it stays out");
  assert.equal(existsSync(join(config, "claude-statusline-previous.json")), false,
    "the default account's saved status line is not replaced");
  const server = json(join(folder, ".claude.json")).mcpServers.granttap;
  assert.equal(server.type, "stdio");
  assert.equal(server.command, "node");
  assert.match(server.args[0], /bin[\\/]granttap-mcp\.mjs$/);
  assert.equal(server.args[1], "mcp");
  assert.equal(existsSync(join(home, ".claude", "settings.json")), false, "the default Claude Code config is untouched");
  assert.equal(existsSync(join(home, ".claude.json")), false);
});

test("an account folder kept from before keeps its own settings and MCP servers", (t) => {
  const { home } = accountSandbox(t);
  const folder = join(home, ".claude-work");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "settings.json"), JSON.stringify({ model: "opus", statusLine: { type: "command", command: "mine" } }));
  writeFileSync(join(folder, ".claude.json"), JSON.stringify({ numStartups: 3,
    mcpServers: { other: { command: "other" }, granttap: { type: "http", url: "http://127.0.0.1:17342/mcp" } } }));
  changeAgentAccount(request({ accountLabel: "Work" }), idle);
  const settings = json(join(folder, "settings.json"));
  assert.equal(settings.model, "opus");
  assert.deepEqual(settings.statusLine, { type: "command", command: "mine" });
  assert.equal(settings.hooks.PreToolUse.length, 1);
  assert.deepEqual(json(join(folder, ".claude.json")), { numStartups: 3,
    mcpServers: { other: { command: "other" }, granttap: { type: "http", url: "http://127.0.0.1:17342/mcp" } } },
    "a GrantTap server the person registered there stands");
});

test("an account folder whose config cannot be read is still added, and the answer says what is missing", (t) => {
  const { home } = accountSandbox(t);
  mkdirSync(join(home, ".claude-work"), { recursive: true });
  writeFileSync(join(home, ".claude-work", ".claude.json"), "{ broken");
  const message = changeAgentAccount(request({ accountLabel: "Work" }), idle);
  assert.match(message, /^Added Claude Code · Work, but GrantTap could not finish its setup: .*\.claude\.json is not a JSON object/);
  assert.equal(readFileSync(join(home, ".claude-work", ".claude.json"), "utf8"), "{ broken");
  assert.deepEqual(listAgentAccounts().map((account) => account.id), ["work"]);
});

test("removing waits for the account's runs and sign-in, and keeps its folder", (t) => {
  const { home } = accountSandbox(t);
  changeAgentAccount(request({ accountLabel: "Work" }), idle);
  const remove = request({ action: "account-remove", account: "work", accountLabel: undefined });
  assert.throws(() => changeAgentAccount(remove, { ...idle, activeRuns: (id) => id === "work" ? 1 : 0 }),
    (error: unknown) => error instanceof AgentAccountRefused && /is running a task/.test(error.message));
  assert.throws(() => changeAgentAccount(remove, { ...idle, signingIn: (id) => id === "work" }),
    /Finish or cancel signing in to Claude Code · Work first/);
  assert.deepEqual(listAgentAccounts().map((account) => account.id), ["work"]);
  const message = changeAgentAccount(remove, idle);
  assert.match(message, /^Removed Claude Code · Work from GrantTap\. Its folder .*\.claude-work stays on this computer/);
  assert.deepEqual(listAgentAccounts(), []);
  assert.equal(existsSync(join(home, ".claude-work", "settings.json")), true);
  assert.equal(changeAgentAccount(remove, idle), "This Claude Code account was already removed.");
});

test("each account's sign-in is read with its own folder; the catalog never waits for it", async (t) => {
  const { home, config } = accountSandbox(t);
  useEnvironment(t, { GRANTTAP_CLAUDE_BIN: fakeClaude(config).bin });
  assert.deepEqual(agentAccountsCatalogStatus(), { agentAccounts: [] }, "always listed, possibly empty");
  changeAgentAccount(request({ accountLabel: "Work" }), idle);
  changeAgentAccount(request({ accountLabel: "Home" }), idle);
  writeFileSync(join(home, ".claude-home", "signed-in"), "");
  t.after(() => { forgetAccountAuthentication("work"); forgetAccountAuthentication("home"); });
  assert.deepEqual(agentAccountsCatalogStatus().agentAccounts.map((account) => account.authentication),
    ["unknown", "unknown"], "unknown until Claude Code has answered");
  const states = await agentAccountStates({ activeRuns: (id) => id === "home" ? 2 : 0 });
  assert.deepEqual(states.map(({ id, label, authentication, activeRequests }) => ({ id, label, authentication, activeRequests })), [
    { id: "work", label: "Work", authentication: "signed-out", activeRequests: 0 },
    { id: "home", label: "Home", authentication: "signed-in", activeRequests: 2 },
  ]);
  assert.deepEqual(agentAccountsCatalogStatus().agentAccounts, [
    { id: "work", agent: "claude", label: "Work", authentication: "signed-out" },
    { id: "home", agent: "claude", label: "Home", authentication: "signed-in" },
  ]);
});
