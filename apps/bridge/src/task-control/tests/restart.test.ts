import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionControl, SessionControlResult } from "../../../../../packages/protocol/schema";
import { forgetUnconfirmedCodexDeliveries } from "../../codex-desktop";
import { controlTaskSession } from "..";

const receipt = (phase: string, threadId?: string) => JSON.stringify({ digest: "a".repeat(64), phase,
  ...(phase === "accepted" ? { turnId: "turn-1" } : {}), ...(threadId ? { threadId } : {}) });

test("a restart forgets only this chat's hand-offs Codex never confirmed", () => {
  const dir = mkdtempSync(join(tmpdir(), "granttap-codex-receipts-"));
  try {
    writeFileSync(join(dir, "one.json"), receipt("sending", "chat-1"));
    writeFileSync(join(dir, "two.json"), receipt("accepted", "chat-1"));
    writeFileSync(join(dir, "three.json"), receipt("sending", "chat-2"));
    writeFileSync(join(dir, "old.json"), receipt("sending"));
    writeFileSync(join(dir, "broken.json"), "{");
    assert.equal(forgetUnconfirmedCodexDeliveries("chat-1", dir), 1);
    assert.deepEqual(readdirSync(dir).sort(), ["broken.json", "old.json", "three.json", "two.json"]);
    assert.equal(forgetUnconfirmedCodexDeliveries("chat-1", join(dir, "missing")), 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("restart is a session control the phone may send and the computer answers in one line", async () => {
  const home = mkdtempSync(join(tmpdir(), "granttap-restart-"));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = join(home, "config");
  mkdirSync(process.env.GRANTTAP_CONFIG_DIR, { recursive: true });
  try {
    const message = SessionControl.parse({ type: "session.control", sessionId: "chat-without-runs", action: "restart",
      createdAt: Date.now() });
    const replies: Array<[boolean, string]> = [];
    let ended = 0;
    await controlTaskSession(message, async (ok, text) => { replies.push([ok, text]); }, () => { ended += 1; });
    assert.deepEqual(replies, [[true, "Restarted: no run was going."]]);
    assert.equal(ended, 1);
    assert.ok(SessionControlResult.safeParse({ type: "session.control.result", sessionId: "c", action: "restart", ok: true,
      message: replies[0]![1], createdAt: 1 }).success);
  } finally {
    if (previous === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test("a run that ignores the stop is killed after the grace", async () => {
  const { forceStopProcesses, runProcess } = await import("../../reply/process");
  const run = runProcess(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
    undefined, 60_000, () => ({ ok: true, text: "" }), undefined, "restart-test-chat");
  await new Promise(done => setTimeout(done, 300));
  const started = Date.now();
  const outcome = await forceStopProcesses("restart-test-chat", 400);
  assert.deepEqual(outcome, { stopped: 1, killed: 1 });
  const result = await run;
  assert.equal(result.ok, false, "a killed run is not an answer");
  assert.ok(Date.now() - started < 5_000);
  assert.deepEqual(await forceStopProcesses("restart-test-chat", 100), { stopped: 0, killed: 0 }, "nothing left to stop");
});
