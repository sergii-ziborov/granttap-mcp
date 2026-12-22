import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DesktopNetworkController } from "..";
import { readNetworkSettings } from "../../../../../bridge/src/device-network/settings";

function fakeRelay(installed: boolean) {
  const calls: string[] = [];
  let running = true;
  return { calls, relay: {
    installed: () => installed,
    install: async () => { calls.push("install"); },
    start: async (port: number) => { calls.push(`start ${port}`); running = true; },
    stop: async () => { calls.push("stop"); running = false; },
    status: async () => ({ installed, running }),
  } };
}

test("turning on this computer's endpoint needs the own relay and reports the endpoint's status", async (t) => {
  process.env.GRANTTAP_CONFIG_DIR = mkdtempSync(join(tmpdir(), "granttap-desktop-network-"));
  t.after(() => { delete process.env.GRANTTAP_CONFIG_DIR; });
  const missing = new DesktopNetworkController(fakeRelay(false).relay);
  await assert.rejects(missing.read("desktop.network_configure", { mode: "directLocal", port: 3201 }), /Install/);
  assert.equal(readNetworkSettings().mode, "managed");

  const { relay, calls } = fakeRelay(true);
  let changed = 0;
  const controller = new DesktopNetworkController(relay, () => { changed += 1; });
  const configured = await controller.read("desktop.network_configure", { mode: "directLocal", port: 3201 }) as {
    settings: unknown; localEndpoint: { enabled: boolean; listening: boolean; port: number; relayPort: number } };
  assert.deepEqual(configured.settings, { mode: "directLocal", endpoint: "", port: 3201 });
  assert.deepEqual(configured.localEndpoint, { enabled: true, listening: false, port: 3201, relayPort: 3202,
    tlsSha256: null, candidates: [] });
  assert.deepEqual(calls, ["stop"], "a relay on the old port is stopped for the monitor to restart");
  assert.equal(changed, 1);
  await controller.read("desktop.own_relay", { action: "start" });
  assert.equal(calls.at(-1), "start 3202");
  const status = await controller.read("desktop.network_status", {}) as { localEndpoint: { enabled: boolean } };
  assert.equal(status.localEndpoint.enabled, true);
  await assert.rejects(controller.read("desktop.network_configure", { mode: "directLocal", port: 65_535 }));
  await controller.read("desktop.network_configure", { mode: "managed", port: 3201 });
  assert.equal(readNetworkSettings().mode, "managed");
  assert.equal(await controller.read("desktop.unknown", {}), undefined);
});
