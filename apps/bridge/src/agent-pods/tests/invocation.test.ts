import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { addAgentAccount } from "../../agent-accounts/registry";
import { podClaudeArgs, podInvocation, podSeesFolder } from "../invocation";
import { chooseEngine, podEngineChoices, PodRefused, prepareEngine, type EngineRunner } from "../engine";
import type { PodAccount } from "../container";
import { podSandbox } from "./support";

test("in a pod Claude Code runs with its permission prompts off, whatever mode the chat asked for", () => {
  assert.deepEqual(podClaudeArgs(["-p", "--permission-mode", "default", "--model", "opus", "hi"]),
    ["--permission-mode", "bypassPermissions", "-p", "--model", "opus", "hi"]);
  assert.deepEqual(podClaudeArgs(["auth", "status"]), ["--permission-mode", "bypassPermissions", "auth", "status"]);
});

test("a run in the pod passes settings by name only, keeps its process id and stops it however it ends", async (t) => {
  const { project, home } = podSandbox(t);
  const account = addAgentAccount("Work", 1, { engine: "podman", folders: [project] }).account as PodAccount;
  const nested = join(project, "app");
  mkdirSync(nested);
  assert.equal(podSeesFolder(account, nested), true);
  assert.equal(podSeesFolder(account, home), false);
  assert.equal(podSeesFolder(account, join(project, "..", "elsewhere")), false);
  const ran: string[][] = [];
  const run: EngineRunner = async (_command, args) => { ran.push(args); return { ok: true, stdout: "", stderr: "" }; };
  const env = { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "7200000", MESH_TOKEN: "secret-value", HOME: home, PATH: "/bin" };
  const invocation = podInvocation("/engines/podman", account, ["-p", "hi"], { cwd: nested, env, passEnv: ["MESH_TOKEN"] }, run);
  assert.equal(invocation.command, "/engines/podman");
  const args = invocation.args;
  assert.deepEqual(args.slice(0, 4), ["exec", "--interactive", "--workdir", args[3]]);
  assert.ok(args.includes("CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS") && args.includes("MESH_TOKEN"));
  assert.ok(!args.some(arg => arg.includes("secret-value")), "a value never appears on the command line");
  assert.ok(!args.includes("HOME") && !args.includes("PATH"), "the computer's own environment stays outside");
  assert.deepEqual(args.slice(-3), ["/root/.local/bin/claude", "-p", "hi"]);
  const token = /\/run\/granttap\/([0-9a-f-]{36})\.pid/.exec(args.join(" "))![1];
  invocation.stop();
  invocation.stop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ran.length, 1, "stopped once");
  assert.match(ran[0]!.join(" "), new RegExp(`^exec granttap-pod-work sh -c p=\\$\\(cat /run/granttap/${token}\\.pid.*kill -TERM.*kill -KILL`));
  assert.throws(() => podInvocation("/engines/podman", account, ["-p"], { cwd: home, env }, run),
    (error: Error) => error instanceof PodRefused && error.message.startsWith(`The pod for Work sees only ${project}.`));
});

test("Podman is preferred; a Mac creates or starts its machine; Docker must be running", async (t) => {
  podSandbox(t);
  assert.deepEqual(podEngineChoices(), [{ engine: "podman", installed: true }]);
  assert.deepEqual(podEngineChoices(process.env, "win32"), [], "Windows paths need translating first");
  assert.equal(chooseEngine(undefined), "podman");
  assert.throws(() => chooseEngine(undefined, []), /Pods need Podman or Docker on a Mac or Linux computer\./);
  const script = (answers: Record<string, { ok?: boolean; stdout?: string; stderr?: string }>) => {
    const calls: string[] = [];
    const run: EngineRunner = async (_command, args) => {
      const key = args.slice(0, 2).join(" ");
      calls.push(key);
      return { ok: answers[key]?.ok ?? true, stdout: answers[key]?.stdout ?? "", stderr: answers[key]?.stderr ?? "" };
    };
    return { calls, run };
  };
  const none = script({ "machine list": { stdout: "[]" } });
  const reports: string[] = [];
  await prepareEngine("podman", detail => reports.push(detail), none.run, "darwin");
  assert.deepEqual(none.calls, ["machine list", "machine init"]);
  assert.match(reports[0]!, /^Creating the Podman machine/);
  const stopped = script({ "machine list": { stdout: '[{"Running":false}]' } });
  await prepareEngine("podman", () => {}, stopped.run, "darwin");
  assert.deepEqual(stopped.calls, ["machine list", "machine start"]);
  const linux = script({});
  await prepareEngine("podman", () => {}, linux.run, "linux");
  assert.deepEqual(linux.calls, [], "Linux runs containers without a machine");
  const failing = script({ "machine list": { stdout: "[]" }, "machine init": { ok: false, stderr: "Error: no space left on device" } });
  await assert.rejects(prepareEngine("podman", () => {}, failing.run, "darwin"),
    /Podman could not create its machine: Error: no space left on device/);
  await assert.rejects(prepareEngine("docker", () => {}, script({}).run, "linux"), /Docker is not installed on this computer\./);
});
