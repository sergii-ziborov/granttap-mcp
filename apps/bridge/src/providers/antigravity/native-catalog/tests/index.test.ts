import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { deliverToSession } from "../../../../reply";
import { beginRecordedTurn } from "../../../../sessions/recorded-conversations";
import { antigravitySession, runAntigravity, scanAntigravity } from "../..";

const desktop = "d152d697-c423-4996-b950-6ff2235626c1";
const ide = "9219f784-2f7e-4fee-ab9f-335eec75257b";
const now = () => new Date().toISOString();

function fixture(t: TestContext) {
  const scope = mkdtempSync(join(tmpdir(), "granttap-antigravity-native-"));
  const previous = { GRANTTAP_ANTIGRAVITY_ROOT: process.env.GRANTTAP_ANTIGRAVITY_ROOT,
    GRANTTAP_CONFIG_DIR: process.env.GRANTTAP_CONFIG_DIR };
  process.env.GRANTTAP_ANTIGRAVITY_ROOT = join(scope, "gemini");
  process.env.GRANTTAP_CONFIG_DIR = join(scope, "granttap");
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(scope, { recursive: true, force: true });
  });
  return (surface: string, id: string, records: string[]) => {
    const transcript = join(scope, "gemini", surface, "brain", id, ".system_generated", "logs", "transcript.jsonl");
    mkdirSync(dirname(transcript), { recursive: true });
    writeFileSync(transcript, records.join("\n") + "\n");
  };
}

const row = (type: string, status: string, created_at = now()) =>
  JSON.stringify({ type, status, created_at, content: "private fixture text", thinking: "private fixture reasoning" });

test("discovers App and IDE conversations without a GrantTap-created transcript or prompt previews", t => {
  const write = fixture(t);
  write("antigravity", desktop, [row("USER_INPUT", "DONE"), row("PLANNER_RESPONSE", "RUNNING")]);
  write("antigravity-ide", ide, [row("PLANNER_RESPONSE", "DONE")]);
  write("antigravity", "not-a-conversation", [row("PLANNER_RESPONSE", "RUNNING")]);
  const sessions = scanAntigravity(10).sessions;
  assert.deepEqual(sessions.map(session => session.sessionId).sort(), [desktop, ide].sort());
  const [app, editor] = [antigravitySession(desktop), antigravitySession(ide)];
  assert.equal(app?.state, "working");
  assert.equal(editor?.state, "idle");
  assert.equal(app?.cwd, undefined);
  assert.ok(app?.title?.includes("Antigravity App"));
  assert.ok(editor?.title?.includes("Antigravity IDE"));
  assert.equal(scanAntigravity(1).sessions[0]?.sessionId, desktop);
  assert.doesNotMatch(JSON.stringify(sessions), /private fixture/);
});

test("refreshes confirmed activity and treats a stale or completed invocation as idle", t => {
  const write = fixture(t);
  write("antigravity", desktop, [row("PLANNER_RESPONSE", "RUNNING")]);
  assert.equal(antigravitySession(desktop)?.state, "working");

  const stale = new Date(Date.now() - 60 * 60_000).toISOString();
  write("antigravity", desktop, [row("PLANNER_RESPONSE", "RUNNING", stale), '{"partial']);
  assert.equal(antigravitySession(desktop)?.state, "idle");

  write("antigravity", desktop, [row("PLANNER_RESPONSE", "RUNNING"), row("PLANNER_RESPONSE", "DONE")]);
  assert.equal(antigravitySession(desktop)?.state, "idle");
});

test("keeps a GrantTap-managed conversation authoritative over its native log", t => {
  const write = fixture(t);
  write("antigravity", desktop, [row("PLANNER_RESPONSE", "DONE")]);
  beginRecordedTurn("antigravity", { sessionId: desktop, cwd: "/fixture/managed", text: "Fixture task" });
  const rows = scanAntigravity(10).sessions;
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.sessionId, desktop);
  assert.equal(rows[0]?.cwd, "/fixture/managed");
  assert.equal(rows[0]?.state, "working");
});

test("a catalog row cannot be resumed through the GrantTap CLI delivery route", async t => {
  const write = fixture(t);
  write("antigravity", desktop, [row("PLANNER_RESPONSE", "RUNNING")]);
  const session = antigravitySession(desktop)!;
  const delivery = await deliverToSession(session, "Fixture reply", 500);
  assert.equal(delivery.ok, false);
  assert.match(delivery.ok ? "" : delivery.error, /Open this conversation in Antigravity/);

  const outcome = await runAntigravity({ session, cwd: "/unverified", text: "Fixture reply", timeoutMs: 500 });
  assert.equal(outcome.ok, false);
  assert.match(outcome.ok ? "" : outcome.error, /Open this conversation in Antigravity/);
});
