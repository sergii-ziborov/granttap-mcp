import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { scanSessions } from "../../../..";
import { readTranscriptHistory } from "../../../../../transcript-history";
import { withMidTurnMessage } from "..";

const attachment = (prompt: unknown, more: Record<string, unknown> = {}) => ({ type: "attachment", uuid: `row-${String(prompt)}`,
  timestamp: "2026-12-29T07:16:03.899Z", sessionId: "chat", cwd: "/tmp",
  attachment: { type: "queued_command", commandMode: "prompt", prompt, ...more } });

test("only what the person wrote becomes a user row", () => {
  assert.equal(withMidTurnMessage(attachment("hello")).message.content, "hello");
  assert.equal(withMidTurnMessage(attachment("hello", { origin: { kind: "human" } })).type, "user");
  for (const row of [attachment("x", { commandMode: "task-notification" }), attachment("x", { isMeta: true }),
    attachment("x", { origin: { kind: "peer" } }), attachment(undefined), { type: "attachment", attachment: { type: "date" } },
    { type: "assistant" }, null]) assert.equal(withMidTurnMessage(row), row);
});

test("a message sent while the agent worked is in the chat's history, in its place", t => {
  const root = mkdtempSync(join(tmpdir(), "granttap-mid-turn-"));
  const previous = process.env.GRANTTAP_CLAUDE_PROJECTS_DIR;
  process.env.GRANTTAP_CLAUDE_PROJECTS_DIR = root;
  t.after(() => {
    if (previous === undefined) delete process.env.GRANTTAP_CLAUDE_PROJECTS_DIR;
    else process.env.GRANTTAP_CLAUDE_PROJECTS_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, "project"));
  const at = (seconds: number) => new Date(Date.now() - 60_000 + seconds * 1_000).toISOString();
  const says = (seconds: number, text: string, stop = "tool_use") => ({ type: "assistant", uuid: `a${seconds}`, sessionId: "chat",
    cwd: root, timestamp: at(seconds), message: { role: "assistant", content: [{ type: "text", text }], stop_reason: stop } });
  writeFileSync(join(root, "project", "chat.jsonl"), [
    { type: "user", uuid: "u1", sessionId: "chat", cwd: root, timestamp: at(0), message: { role: "user", content: "Run the tests" } },
    says(1, "Running"), { ...attachment("What is 17+25?"), cwd: root, timestamp: at(2) }, says(3, "42"), says(4, "Done", "end_turn"),
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  const session = scanSessions().sessions.find(item => item.sessionId === "chat")!;
  assert.equal(session.title, "Run the tests");
  assert.equal(session.state, "idle");
  assert.deepEqual(readTranscriptHistory(session)!.entries.map(entry => [entry.kind, entry.text]).slice(0, 4),
    [["user", "Run the tests"], ["message", "Running"], ["user", "What is 17+25?"], ["message", "42"]]);
});
