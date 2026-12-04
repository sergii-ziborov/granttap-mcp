import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionControl, SessionControlResult } from "../../../../../packages/protocol/schema";
import { forgetUnconfirmedCodexDeliveries } from "../../codex-desktop";
import { isSessionPaused, setSessionPaused } from "../../config";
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

test("a safety-stopped chat lifts its local pause without replaying and refuses a forced restart", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "granttap-restart-safety-"));
  const root = join(home, "sessions");
  const environment = {
    GRANTTAP_CONFIG_DIR: join(home, "config"),
    GRANTTAP_CODEX_SESSIONS_DIR: root,
    GRANTTAP_CODEX_BIN: "/usr/bin/false",
  };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  const sessionId = "01a00000-1000-7000-8000-000000000777";
  const at = Date.now() - 4_000;
  const day = join(root, "2026", "11", "17");
  mkdirSync(day, { recursive: true });
  const rows = [
    { type: "session_meta", payload: { id: sessionId, cwd: home, source: "exec", originator: "codex_exec" } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Fixture" }] } },
    { type: "event_msg", payload: { type: "task_complete", error: {
      codex_error_info: "misalignment_policy_violation", message: "This request was blocked by our safety systems.",
    } } },
  ];
  writeFileSync(join(day, `rollout-2026-11-17T00-00-00-${sessionId}.jsonl`),
    rows.map((row, index) => JSON.stringify({ ...row, timestamp: new Date(at + index).toISOString() })).join("\n") + "\n");
  setSessionPaused(sessionId, true);
  const replies: Array<[boolean, string]> = [];
  for (const action of ["resume", "restart"] as const) {
    await controlTaskSession({ type: "session.control", sessionId, action, continue: true, createdAt: at },
      async (ok, text) => { replies.push([ok, text]); });
  }
  assert.equal(isSessionPaused(sessionId), false);
  assert.equal(replies[0]?.[0], true);
  assert.match(replies[0]![1], /safety check/i);
  assert.equal(replies[1]?.[0], false);
  assert.match(replies[1]![1], /safety check/i);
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
