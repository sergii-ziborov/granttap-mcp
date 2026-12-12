import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { addAgentAccount } from "../../agent-accounts/registry";
import type { PodAccount } from "../container";
import { podStatus, readyPod, setUpPod } from "../lifecycle";
import { podSandbox, until } from "./support";

test("a run starts a stopped pod, and is refused while it is set up, after it failed or without its container", async (t) => {
  const { project, engines, calls } = podSandbox(t);
  const account = addAgentAccount("Work", 1, { engine: "podman", folders: [project] }).account as PodAccount;
  await assert.rejects(readyPod(account), /The pod for Work has no container any more\. Set it up again from Devices\./);
  const setup = setUpPod(account);
  await assert.rejects(readyPod(account), /The pod for Work is still being set up/);
  await setup;
  assert.equal(podStatus(account).phase, "ready");
  writeFileSync(join(engines, "created"), "false\n");
  assert.equal(await readyPod(account), join(engines, "podman"));
  assert.ok(calls().includes("start granttap-pod-work"), "a stopped container is started");
  const script = join(engines, "podman"), original = readFileSync(script, "utf8");
  writeFileSync(join(engines, "created"), "");
  writeFileSync(script, original.replace('"container inspect")', '"container inspect") echo "Error: no such container" >&2; exit 125 ;;\n  "never")')
    .replace('"run --detach") echo true', '"run --detach") echo "Error: image not known" >&2; exit 125 ;;\n  "never") echo true'));
  await setUpPod(account);
  writeFileSync(script, original);
  assert.equal(podStatus(account).phase, "failed");
  await assert.rejects(readyPod(account),
    /The pod for Work could not be set up: The pod's container could not be created: Error: image not known/);
  await until(() => calls().length > 0);
});
