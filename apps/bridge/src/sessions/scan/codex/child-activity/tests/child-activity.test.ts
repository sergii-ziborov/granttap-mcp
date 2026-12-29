import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { codexChildActivity, scanCodex } from "../..";
import { scanChildActivity } from "../../../..";

const line = (value: unknown) => `${JSON.stringify(value)}\n`;

test("an open chat reads an agent's log again only after it changed, and never its own log", t => {
  const root = mkdtempSync(join(tmpdir(), "granttap-child-activity-"));
  const previous = process.env.GRANTTAP_CODEX_SESSIONS_DIR;
  process.env.GRANTTAP_CODEX_SESSIONS_DIR = root;
  t.after(() => {
    if (previous === undefined) delete process.env.GRANTTAP_CODEX_SESSIONS_DIR;
    else process.env.GRANTTAP_CODEX_SESSIONS_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const now = Date.now(), settled = new Date(Math.floor(now / 1000) * 1000);
  const file = (name: string) => join(root, `${name}.jsonl`);
  const message = (at: number, text: string) => line({ type: "event_msg", timestamp: at,
    payload: { type: "agent_message", message: text } });
  writeFileSync(file("parent"), line({ type: "session_meta", timestamp: now, payload: { id: "parent", cwd: root, source: "vscode" } })
    + line({ type: "event_msg", timestamp: now, payload: { type: "user_message", message: "Parent task" } }));
  for (const name of ["child-1", "child-2"]) {
    writeFileSync(file(name), line({ type: "session_meta", timestamp: now, payload: { id: name, cwd: root,
      source: { subagent: { thread_spawn: { parent_thread_id: "parent", depth: 1, agent_nickname: name } } } } })
      + message(now + 1, `First from ${name}`));
    utimesSync(file(name), settled, settled);
  }
  const parent = scanCodex().sessions[0]!;
  // A log rewritten with the same size and time looks unchanged, so its old rows show it was not read again.
  const texts = () => codexChildActivity(parent).map(entry => entry.text);
  assert.deepEqual(texts().sort(), ["First from child-1", "First from child-2"]);

  writeFileSync(file("child-1"), readFileSync(file("child-1"), "utf8").replace("First", "FIRST"));
  utimesSync(file("child-1"), settled, settled);
  assert.ok(texts().includes("First from child-1"), "an unchanged log is not read again");
  appendFileSync(file("child-2"), message(now + 5, "Second from child-2"));
  assert.ok(texts().includes("Second from child-2"), "a changed log is");

  const shown = scanChildActivity(parent);
  assert.ok(shown.length > 0 && shown.every(entry => entry.childThreadId), "only agents' rows");
});
