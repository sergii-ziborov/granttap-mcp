import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { saveAccountLink } from "../../apps/bridge/src/account-recovery/link";
import { machineProof } from "../../apps/mcp/src/oauth/consent/website-session";

test("the connect request proves this computer's machine with its token, only over https and only for that machine", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-machine-proof-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(async () => { delete process.env.GRANTTAP_CONFIG_DIR; await rm(root, { recursive: true, force: true }); });
  const machineId = "22222222-2222-4222-8222-222222222222";
  const snapshot = { clientName: "GrantTap MCP", computerName: "pc", paired: true, roomPrefix: "", phones: [],
    providers: [], relayStatus: "unknown" as const, machineId,
    mesh: { present: false, thisComputer: "pc", computers: ["pc"], openTasks: 0 } };
  assert.deepEqual(machineProof("https://granttap.com", snapshot), {}, "no sign-in, nothing to prove");
  saveAccountLink({ accountId: "11111111-1111-4111-8111-111111111111", machineId, machineToken: "A".repeat(43) });
  assert.deepEqual(machineProof("https://granttap.com", snapshot), { "x-granttap-machine": "A".repeat(43) });
  assert.deepEqual(machineProof("http://127.0.0.1:9", snapshot), {}, "never over plain http");
  assert.deepEqual(machineProof("not a url", snapshot), {});
  assert.deepEqual(machineProof("https://granttap.com", { ...snapshot, machineId: undefined }), {});
  assert.deepEqual(machineProof("https://granttap.com",
    { ...snapshot, machineId: "44444444-4444-4444-8444-444444444444" }), {}, "another machine is never proved");
});
