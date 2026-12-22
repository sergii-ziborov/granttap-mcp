import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { DeviceManagementRequest } from "../../../../../packages/protocol/schema";
import { agentAccountsCatalogStatus, changeAgentAccount, type AccountActivity } from "../../agent-accounts/device-actions";
import { accountAuthentication } from "../../agent-accounts/authentication";
import { AgentAccountRefused, agentAccount, listAgentAccounts } from "../../agent-accounts/registry";
import { ProviderLogins } from "../../device-management/login";
import { createAntigravitySession, deliverToSession } from "../../reply";
import { scanSessions } from "../../sessions";
import { useEnvironment } from "../../agent-accounts/tests/support";
import { POD_AGENTS } from "../recipes";
import { podSandbox, until } from "./support";

const idle: AccountActivity = { activeRuns: () => 0, signingIn: () => false };
const request = (fields: Partial<DeviceManagementRequest>): DeviceManagementRequest => ({ type: "device.manage",
  requestId: "r", computerId: "mac", agent: "antigravity", createdAt: Date.now(), action: "account-add", ...fields });
const podOf = () => agentAccountsCatalogStatus().agentAccounts[0]?.pod;
const AGY = "/root/.local/bin/agy";
const CONVERSATION = "c0ffee00-1234-4abc-8def-0123456789ab";

/** agy in stream-json mode, as in the pod; `login --status` exits 0 once `agy-signed-in` is beside it. */
const FAKE_AGY = `const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2);
if (args[0] === "login") process.exit(fs.existsSync(path.join(__dirname, "agy-signed-in")) ? 0 : 1);
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { input += chunk; });
process.stdin.on("end", () => {
  fs.appendFileSync(path.join(__dirname, "agy-runs.jsonl"), JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
  const id = ${JSON.stringify(CONVERSATION)}, text = JSON.parse(input).message.content + " in the pod";
  console.log(JSON.stringify({ event: "step_update", step_update: { conversation_id: id, step_type: "agent_response",
    state: "DONE", step_index: 1, text_delta: text } }));
  console.log(JSON.stringify({ event: "result", result: { conversation_id: id, status: "SUCCESS", response: text } }));
});
`;

test("2026-12-21: an Antigravity pod keeps agy's ~/.gemini in its own folder on this computer and installs agy itself", async (t) => {
  const { home, project, calls, inPod, engines } = podSandbox(t);
  inPod(AGY, FAKE_AGY);
  assert.deepEqual(POD_AGENTS, ["claude", "kimi", "antigravity"], "every agent with a pod recipe");
  assert.throws(() => changeAgentAccount(request({ accountLabel: "Plain" }), idle),
    (error: Error) => error instanceof AgentAccountRefused && /^Google Antigravity accounts run in a pod\./.test(error.message));
  assert.match(changeAgentAccount(request({ accountLabel: "Work", accountPod: { folders: [project] } }), idle),
    /^Added Google Antigravity · Work in a Podman pod\./);
  await until(() => podOf()?.phase === "ready");
  const folder = join(home, ".gemini-work");
  const run = calls().find(call => call.startsWith("run --detach"))!;
  assert.ok(run.includes(`--volume ${folder}:/root/.gemini `), "agy's state lives in the account's folder");
  assert.ok(!/--env (CLAUDE_CONFIG_DIR|KIMI_CODE_HOME|IS_SANDBOX)/.test(run), run);
  assert.ok(calls().includes(`exec granttap-pod-work bash -c test -x ${AGY} `
    + "|| curl -fsSL https://antigravity.google/cli/install.sh | bash"), "Google's own installer");
  assert.ok(calls().includes(`exec granttap-pod-work ${AGY} --version`));
  const account = listAgentAccounts()[0]!;
  assert.equal(account.agent, "antigravity");
  // The catalog read the sign-in while the pod was being set up ("unknown"); a minute later it is read again.
  assert.equal(await accountAuthentication(account, Date.now() + 120_000), "signed-out", "agy login --status exits 1");
  writeFileSync(join(engines, "agy-signed-in"), "");
  assert.equal(await accountAuthentication(account, Date.now() + 240_000), "signed-in", "and 0 once signed in");
  assert.ok(calls().some(call => call.startsWith("exec --interactive") && call.endsWith(`granttap ${AGY} login --status`)));
});

test("an Antigravity pod chat runs agy in the pod, is recorded with its account and continues the same conversation there", async (t) => {
  const { home, project, calls, inPod, engines, config } = podSandbox(t);
  inPod(AGY, FAKE_AGY);
  // The sandbox names its own Claude projects folder, so the catalog reads only providers given a folder too.
  useEnvironment(t, { GRANTTAP_ANTIGRAVITY_BIN: join(home, "no-agy-on-this-computer"), GRANTTAP_RUN_SURVIVAL: "0",
    GRANTTAP_ANTIGRAVITY_ROOT: join(home, "host-gemini") });
  changeAgentAccount(request({ accountLabel: "Work", accountPod: { folders: [project] } }), idle);
  await until(() => podOf()?.phase === "ready");
  const account = agentAccount("work")!;
  const created = await createAntigravitySession("Start", project, 10_000, [], undefined, "op-agy", undefined,
    undefined, undefined, account);
  assert.deepEqual(created, { ok: true, sessionId: CONVERSATION, text: "Start in the pod" });
  const exec = calls().find(call => call.startsWith("exec --interactive"))!;
  assert.match(exec, /^exec --interactive --workdir \S+ granttap-pod-work sh -c /);
  assert.ok(exec.includes(`granttap ${AGY} --input-format stream-json --output-format stream-json --sandbox`), exec);
  const chat = scanSessions().sessions.find(row => row.sessionId === CONVERSATION);
  assert.deepEqual([chat?.agent, chat?.account, chat?.accountLabel], ["antigravity", "work", "Work"]);
  assert.deepEqual(await deliverToSession(chat!, "Go on", 10_000), { ok: true, sessionId: CONVERSATION, text: "Go on in the pod" });
  const runs = readFileSync(join(engines, "agy-runs.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(runs.map(run => run.args.includes("--conversation")), [false, true], "the same conversation, in the pod");
  const outside = await createAntigravitySession("Elsewhere", config, 10_000, [], undefined, "op-out", undefined,
    undefined, undefined, account);
  assert.ok(!outside.ok && outside.error.startsWith(`The pod for Work sees only ${project}.`), JSON.stringify(outside));
});

test("an Antigravity pod signs in inside its pod: agy login --no-browser, the code to its stdin", async (t) => {
  const { project, engines } = podSandbox(t);
  changeAgentAccount(request({ accountLabel: "Work", accountPod: { folders: [project] } }), idle);
  await until(() => podOf()?.phase === "ready");
  const launched: Array<{ command: string; args: string[]; child: EventEmitter & { stdout: PassThrough; stdin: PassThrough } }> = [];
  const logins = new ProviderLogins(((command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(),
      stdin: new PassThrough(), kill: () => true });
    launched.push({ command, args, child });
    return child;
  }) as never, () => undefined);
  const events: Array<{ phase: string; account?: string }> = [];
  const flow = logins.start("a:phone", "antigravity", value => events.push(value), agentAccount("work"));
  assert.equal(launched[0]?.command, join(engines, "podman"));
  assert.deepEqual(launched[0]!.args.slice(-3), [AGY, "login", "--no-browser"]);
  let typed = "";
  launched[0]!.child.stdin.on("data", chunk => { typed += chunk; });
  launched[0]!.child.stdout.write("Open https://accounts.google.com/o/oauth2/auth?client_id=x\n");
  assert.deepEqual([events.at(-1)?.phase, events.at(-1)?.account], ["awaiting-code", "work"]);
  logins.code("a:phone", "antigravity", flow.operationId, "4/synthetic-code", "work");
  assert.equal(typed, "4/synthetic-code\n");
});
