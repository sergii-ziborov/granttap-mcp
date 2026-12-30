import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Payload } from "../../../../../../packages/protocol/schema";
import { createPairing, machineConfigPath, saveConfig, saveRuntimeConfig } from "../../../config";
import { startSessionMonitor } from "../..";

test("a primary monitor leaves a failed phone request unacknowledged and refreshes its connection after storage returns",
  async t => {
    const directory = mkdtempSync(join(tmpdir(), "granttap-monitor-storage-"));
    const previous = process.env.GRANTTAP_CONFIG_DIR;
    process.env.GRANTTAP_CONFIG_DIR = directory;
    const { machineCfg } = createPairing("ws://127.0.0.1:1");
    saveConfig(machineConfigPath(), machineCfg);
    saveRuntimeConfig({ meshEnabled: false, providerSettings: { claude: false, codex: false, cursor: false, grok: false } });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let deliver: (payload: Payload, peer: string) => Promise<boolean> = async () => false;
    let recovery = 0, granted = 0;
    let connected: () => Promise<void> = async () => {};
    const replies: string[] = [];
    const link = {
      room: machineCfg.room, isConnected: true,
      onConnected: (listen: typeof connected) => { connected = listen; return () => {}; },
      onMessage: (listen: typeof deliver) => { deliver = listen; return () => {}; },
      setSessionKey: () => {}, sendSession: async () => {},
      refreshConnection: () => { recovery++; },
      send: async (message: Payload) => {
        if (message.type === "session.key.grant") {
          granted++;
          throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
        }
        replies.push(message.type);
      },
    };
    const monitor = startSessionMonitor(link as never, { primary: true });
    t.after(async () => {
      monitor.close();
      await new Promise<void>(resolve => setImmediate(resolve));
      if (previous == null) delete process.env.GRANTTAP_CONFIG_DIR;
      else process.env.GRANTTAP_CONFIG_DIR = previous;
      rmSync(directory, { recursive: true, force: true });
    });
    link.isConnected = false;
    assert.equal(monitor.isLeader(), false);
    await deliver({ type: "hello", role: "phone", deviceName: "Fixture", createdAt: 0 }, machineCfg.peerPublicKey);
    assert.equal(replies.length, 0, "a disconnected monitor never answers as leader");
    link.isConnected = true;
    assert.ok(monitor.isLeader());
    await deliver({ type: "hello", role: "phone", deviceName: "Fixture", createdAt: 1 }, machineCfg.peerPublicKey);
    assert.ok(replies.includes("approvals.status"));
    const pending = deliver({ type: "session.changes.query", sessionId: "isolated", requestId: "r-1", createdAt: 1 },
      machineCfg.peerPublicKey);
    assert.deepEqual(monitor.updateBlockers(), [{ kind: "command", count: 1 }]);
    assert.equal(await pending, false);
    assert.deepEqual(monitor.updateBlockers(), []);
    assert.equal(granted, 1);
    assert.equal(recovery, 0);
    t.mock.timers.tick(30_000);
    assert.equal(recovery, 1);
    assert.equal(granted, 1, "the monitor did not resubmit the phone request");
    await deliver({ type: "session.changes.query", sessionId: "isolated", requestId: "r-2", createdAt: 2 },
      machineCfg.peerPublicKey);
    assert.equal(granted, 2);
    await connected();
    t.mock.timers.tick(300_000);
    assert.equal(recovery, 1, "a replacement connection cancels the earlier storage watch");
  });
