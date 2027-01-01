import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { serveDirectly } from "../serve-directly";
import { readNetworkSettings, writeNetworkSettings } from "../settings";

const hosted = { relayUrl: "wss://relay.granttap.com" };

function folder(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "granttap-serve-directly-"));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(() => {
    if (previous === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
}

test("a computer paired through GrantTap starts serving phones itself", async t => {
  folder(t);
  const lines: string[] = [];
  const settings = await serveDirectly(hosted, true, line => lines.push(line), async () => true);
  assert.deepEqual(settings, { mode: "directLocal", endpoint: "", port: 3201 });
  assert.deepEqual(readNetworkSettings(), settings);
  assert.equal(lines.length, 1);
  await serveDirectly(hosted, true, line => lines.push(line), async () => true);
  assert.equal(lines.length, 1, "once");
});

test("a port another program holds is passed over, with its loopback neighbour", async t => {
  folder(t);
  const taken = new Set([3201, 3204]);
  const settings = await serveDirectly(hosted, true, () => {}, async port => !taken.has(port));
  assert.equal(settings.port, 3205);
});

test("another monitor, an own relay and every choice the person made stay as they are", async t => {
  folder(t);
  const yes = async () => true;
  assert.equal((await serveDirectly(hosted, false, () => {}, yes)).mode, "managed");
  assert.equal((await serveDirectly({ relayUrl: "wss://own.example" }, true, () => {}, yes)).mode, "managed");
  const own = { mode: "selfHosted" as const, endpoint: "wss://own.example", port: 3201 };
  writeNetworkSettings(own);
  assert.deepEqual(await serveDirectly(hosted, true, () => {}, yes), own);
});
