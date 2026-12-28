import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { DeviceManagementRequest } from "../../../../../packages/protocol/schema";
import { DeviceManagementRequest as RequestSchema } from "../../../../../packages/protocol/schema";
import { agentAccountsCatalogStatus, changeAgentAccount, type AccountActivity } from "../../agent-accounts/device-actions";
import { accountAuthentication } from "../../agent-accounts/authentication";
import { AgentAccountRefused, agentAccount, listAgentAccounts, removeAgentAccount } from "../../agent-accounts/registry";
import { createKimiSession, deliverToSession } from "../../reply";
import { scanSessions } from "../../sessions";
import { ProviderLogins } from "../../device-management/login";
import { useEnvironment } from "../../agent-accounts/tests/support";
import { podSandbox, until } from "./support";

const idle: AccountActivity = { activeRuns: () => 0, signingIn: () => false };
const request = (fields: Partial<DeviceManagementRequest>): DeviceManagementRequest => ({ type: "device.manage",
  requestId: "r", computerId: "mac", agent: "kimi", createdAt: Date.now(), action: "account-add", ...fields });
const podOf = () => agentAccountsCatalogStatus().agentAccounts[0]?.pod;
const KIMI = "/root/.kimi-code/bin/kimi";
const SESSION = "session_0b5e3c1d-2f4a-4b6c-8d7e-9f0a1b2c3d4e";

/** Kimi Code in print mode, as in the pod: its session goes to `KIMI_CODE_HOME`'s index at once, its name last. */
const FAKE_KIMI = `const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2), home = process.env.KIMI_CODE_HOME;
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { input += chunk; });
process.stdin.on("end", () => {
  fs.appendFileSync(path.join(home, "runs.jsonl"), JSON.stringify({ args, home, cwd: process.cwd() }) + "\\n");
  if (!args.includes("-S")) fs.appendFileSync(path.join(home, "session_index.jsonl"),
    JSON.stringify({ sessionId: ${JSON.stringify(SESSION)}, workDir: process.cwd() }) + "\\n");
  const say = value => console.log(JSON.stringify(value));
  setTimeout(() => {
    fs.writeFileSync(path.join(home, "printed"), "");
    say({ role: "assistant", content: (args.includes("-S") ? "Continued" : "Started") + " in the pod" });
    say({ role: "meta", type: "session.resume_hint", session_id: ${JSON.stringify(SESSION)} });
  }, 700);
});
`;

test("2026-12-21: a Kimi Code account is added only as a pod, set up with Kimi's own installer and its own data folder", async (t) => {
  const { home, project, calls } = podSandbox(t);
  assert.throws(() => changeAgentAccount(request({ accountLabel: "Plain" }), idle),
    (error: Error) => error instanceof AgentAccountRefused && /^Kimi Code accounts run in a pod\./.test(error.message));
  assert.equal(listAgentAccounts().length, 0, "no plain Kimi Code account is recorded");
  const answer = changeAgentAccount(request({ accountLabel: "Work", accountPod: { folders: [project] } }), idle);
  assert.match(answer, /^Added Kimi Code · Work in a Podman pod\. It is being set up now/);
  assert.equal(listAgentAccounts()[0]?.agent, "kimi");
  await until(() => podOf()?.phase === "ready");
  const folder = join(home, ".kimi-code-work");
  const run = calls().find(call => call.startsWith("run --detach"))!;
  assert.ok(run.includes(`--volume ${folder}:${folder}`), "Kimi Code's data folder at its own path");
  assert.ok(run.includes(`--env KIMI_CODE_HOME=${folder}`));
  assert.ok(!run.includes("CLAUDE_CONFIG_DIR") && !run.includes(".claude-work"), "nothing of Claude Code's");
  assert.ok(calls().some(call => call === `exec granttap-pod-work bash -c test -x ${KIMI} `
    + "|| curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash"), "Kimi's own installer");
  assert.ok(calls().includes(`exec granttap-pod-work ${KIMI} --version`));
  assert.deepEqual(agentAccountsCatalogStatus().agentAccounts.map(({ id, agent, label }) => ({ id, agent, label })),
    [{ id: "work", agent: "kimi", label: "Work" }]);
  assert.equal(await accountAuthentication(listAgentAccounts()[0]!), "signed-out");
  mkdirSync(join(folder, "credentials"), { recursive: true });
  writeFileSync(join(folder, "credentials", "kimi-code.json"), JSON.stringify({ access_token: "synthetic" }));
  assert.equal(await accountAuthentication(listAgentAccounts()[0]!, Date.now() + 120_000), "signed-in",
    "its sign-in is read from its own folder");
  assert.match(changeAgentAccount(request({ action: "account-remove", account: "work" }), idle),
    /^Removed Kimi Code · Work from GrantTap\. Its pod's container is removed\. Its folder ~\/\.kimi-code-work stays/);
  // The container goes in the background; the sandbox is removed only after the engine was asked.
  await until(() => calls().includes("rm --force granttap-pod-work"));
});

test("the wire: account-add, sign-in and removal name kimi; a plain kimi account-add parses and is refused on the computer", () => {
  const wire = (fields: object) => RequestSchema.safeParse({ type: "device.manage", requestId: "r", computerId: "mac",
    createdAt: 1, ...fields }).success;
  assert.equal(wire({ action: "account-add", agent: "kimi", accountLabel: "Work", accountPod: { folders: ["/work"] } }), true);
  assert.equal(wire({ action: "account-add", agent: "antigravity", accountLabel: "Work", accountPod: { folders: ["/work"] } }), true);
  assert.equal(wire({ action: "provider-login", agent: "kimi", account: "work" }), true);
  assert.equal(wire({ action: "provider-login-code", agent: "antigravity", account: "work", operationId: "o", code: "c" }), true);
  assert.equal(wire({ action: "account-remove", agent: "kimi", account: "work" }), true);
  assert.equal(wire({ action: "account-add", agent: "codex", accountLabel: "Work", accountPod: { folders: ["/work"] } }), false);
  assert.equal(wire({ action: "provider-login", agent: "grok", account: "work" }), false);
});

test("a Kimi Code pod chat runs through podman exec with its data folder, is found early and continues in the same pod", async (t) => {
  const { home, project, calls, inPod, config } = podSandbox(t);
  inPod(KIMI, FAKE_KIMI);
  useEnvironment(t, { GRANTTAP_KIMI_BIN: join(home, "no-kimi-on-this-computer"), KIMI_CODE_HOME: join(home, "host-kimi"),
    GRANTTAP_RUN_SURVIVAL: "0" });
  changeAgentAccount(request({ accountLabel: "Work", accountPod: { folders: [project] } }), idle);
  await until(() => podOf()?.phase === "ready");
  const account = agentAccount("work")!, folder = join(home, ".kimi-code-work");
  const opened: Array<{ id: string; early: boolean }> = [];
  const runs = () => readFileSync(join(folder, "runs.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const created = await createKimiSession("Start", project, 10_000, [], undefined, "op-kimi", undefined,
    id => opened.push({ id, early: !existsSync(join(folder, "printed")) }), undefined, account);
  assert.deepEqual(created, { ok: true, sessionId: SESSION, text: "Started in the pod" });
  assert.deepEqual(opened, [{ id: SESSION, early: true }], "found early, from the account's own session index");
  const exec = calls().find(call => call.startsWith("exec --interactive"))!;
  assert.match(exec, new RegExp(`^exec --interactive --workdir \\S+ --env KIMI_CODE_HOME=${folder} granttap-pod-work sh -c `));
  assert.ok(exec.endsWith(`granttap ${KIMI} -p --stdin --output-format stream-json`), exec);
  assert.ok(!existsSync(join(home, "host-kimi", "session_index.jsonl")), "the computer's own Kimi Code is untouched");

  const chat = scanSessions().sessions.find(row => row.sessionId === SESSION);
  assert.deepEqual([chat?.agent, chat?.account, chat?.accountLabel], ["kimi", "work", "Work"], "the chat names its account");
  assert.deepEqual(await deliverToSession(chat!, "Go on", 10_000), { ok: true, sessionId: SESSION, text: "Continued in the pod" });
  assert.deepEqual(runs().map(run => [run.home, run.args.includes("-S")]), [[folder, false], [folder, true]]);
  assert.equal(calls().filter(call => call.startsWith("exec --interactive") && call.includes("granttap-pod-work")).length, 2);

  const outside = await createKimiSession("Elsewhere", config, 10_000, [], undefined, "op-out", undefined, undefined,
    undefined, account);
  assert.ok(!outside.ok && outside.error.startsWith(`The pod for Work sees only ${project}.`), JSON.stringify(outside));
  removeAgentAccount("work");
  const gone = await deliverToSession(chat!, "Again", 10_000);
  assert.ok(!gone.ok && gone.error.startsWith("Kimi Code · Work is no longer on this computer."), JSON.stringify(gone));
  assert.equal(runs().length, 2, "a chat of a removed account never runs in the computer's own Kimi Code");
});

test("a Kimi Code pod signs in inside its pod with its data folder, and only as Kimi Code", async (t) => {
  const { home, project, engines } = podSandbox(t);
  changeAgentAccount(request({ accountLabel: "Work", accountPod: { folders: [project] } }), idle);
  await until(() => podOf()?.phase === "ready");
  const launched: Array<{ command: string; args: string[] }> = [];
  const logins = new ProviderLogins(((command: string, args: string[]) => {
    launched.push({ command, args });
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(),
      stdin: new PassThrough(), kill: () => true });
    return child;
  }) as never, () => undefined);
  const account = agentAccount("work")!;
  assert.throws(() => logins.start("a:phone", "claude", () => {}, account), /Work is a Kimi Code account\./);
  const flow = logins.start("a:phone", "kimi", () => {}, account);
  assert.equal(flow.account, "work");
  assert.equal(launched[0]?.command, join(engines, "podman"), "no Kimi Code on this computer is needed");
  const args = launched[0]!.args;
  assert.ok(args.includes(`KIMI_CODE_HOME=${join(home, ".kimi-code-work")}`));
  assert.deepEqual(args.slice(-2), [KIMI, "login"]);
  assert.equal(logins.activeForAccount("work"), true, "its removal waits for the sign-in");
});
