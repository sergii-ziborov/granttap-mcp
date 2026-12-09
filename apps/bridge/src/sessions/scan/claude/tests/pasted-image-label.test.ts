import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActivityEntry, SessionInfo } from "../../../../../../../packages/protocol/schema";
import { appendClaudeActivity, claudeChildSummary } from "..";
import { parseClaudeFile } from "../parse";
import { latestRequest } from "../../../../task-activities/latest-requests";

const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } };
const label = { type: "text", text: "[Image: source: /private/tmp/claude-shot/Screenshot 1.png]" };

function rows(content: unknown[]): string[] {
  return [JSON.stringify({ type: "user", sessionId: "pasted", cwd: "/tmp", uuid: "u-1",
    timestamp: new Date(1_000).toISOString(), message: { role: "user", content } })];
}

function chat(content: unknown[]): ActivityEntry[] {
  const session = { sessionId: "pasted", agent: "claude", lastActivityAt: 1_000 } as SessionInfo;
  const out: ActivityEntry[] = [];
  appendClaudeActivity({ out, seen: new Set(), session, lines: rows(content), observations: new Map() });
  return out;
}

test("Claude's label for a pasted image is not a chat message, a title, or a child title", t => {
  const pasted = chat([label, { type: "text", text: "[Image #1]\n[Image #2]" }, image]);
  assert.deepEqual(pasted.map(entry => [entry.text, entry.attachments]), [["Image", ["Image"]]]);

  const root = mkdtempSync(join(tmpdir(), "granttap-claude-image-label-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "pasted.jsonl");
  writeFileSync(file, [...rows([label, image]), JSON.stringify({ type: "user", sessionId: "pasted",
    timestamp: new Date(2_000).toISOString(), message: { role: "user", content: "make it blue" } })].join("\n"));
  assert.equal(parseClaudeFile(file)!.session.title, "make it blue");
  assert.equal(claudeChildSummary(file, "parent", rows([label, image])).title, undefined);
});

test("the person's words beside a pasted image, and a label without an image, stay visible", () => {
  assert.deepEqual(chat([{ type: "text", text: "why is [Image #1] red?" }, image]).map(entry => entry.text),
    ["why is [Image #1] red?", "Image"]);
  assert.deepEqual(chat([{ type: "text", text: "[Image #1]\nfix this" }, image]).map(entry => entry.text),
    ["[Image #1]\nfix this", "Image"]);
  assert.deepEqual(chat([label]).map(entry => entry.text), [label.text]);
});

const user = (seconds: number, content: string) => JSON.stringify({ type: "user", sessionId: "limited", cwd: "/tmp",
  uuid: `u-${seconds}`, timestamp: new Date(seconds * 1_000).toISOString(), message: { role: "user", content } });

test("Claude Code's prompts around a usage limit do not name the chat", t => {
  const root = mkdtempSync(join(tmpdir(), "granttap-claude-limit-title-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "limited.jsonl");
  // On 30 November 2026 two chats on a PC read "[Usage limit reached; a short…" and "I hit my usage limit while you…".
  writeFileSync(file, [
    user(1, "I hit my usage limit while you were working, but it has reset now. Please continue from where you left off."),
    user(2, "[Usage limit reached; a short grace allowance remains, then this turn is cut off without warning.]"),
    user(3, "Fix the login screen on Windows"),
  ].join("\n") + "\n");
  assert.equal(parseClaudeFile(file)!.session.title, "Fix the login screen on Windows");
  writeFileSync(file, user(1, "I hit my usage limit while you were working, but it has reset now. Please continue.") + "\n");
  assert.notEqual(parseClaudeFile(file)!.session.title, "I hit my usage limit while you were working, but it has reset now. Please continue.");
});

test("a subagent's last activity is its rows' time, not when its file was last touched", t => {
  // On 30 November 2026 a July subagent file changed at 22:09; its chat showed in Now as active an hour ago.
  const root = mkdtempSync(join(tmpdir(), "granttap-claude-child-time-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "agent-old.jsonl");
  const july = Date.parse("2026-07-08T22:20:34Z");
  const rows = [JSON.stringify({ type: "user", sessionId: "parent", isSidechain: true, agentId: "old",
    timestamp: new Date(july).toISOString(), message: { role: "user", content: "Check the icons" } })];
  writeFileSync(file, rows.join("\n") + "\n");
  assert.equal(claudeChildSummary(file, "parent", rows).lastActivityAt, july);
  const untimed = [JSON.stringify({ type: "user", sessionId: "parent", message: { role: "user", content: "no time" } })];
  assert.ok(claudeChildSummary(file, "parent", untimed).lastActivityAt > july, "a file with no row times falls back to its own time");
});

// 2026-12-09: the Lock Screen card names a chat by the person's latest request, as the phone's list does.
test("a chat keeps its first message as its title and remembers the latest request for the card", t => {
  const root = mkdtempSync(join(tmpdir(), "granttap-claude-latest-request-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "requests.jsonl");
  const said = (seconds: number, content: unknown, extra: object = {}) => JSON.stringify({ type: "user",
    sessionId: "requests", cwd: "/tmp", timestamp: new Date(seconds * 1_000).toISOString(),
    message: { role: "user", content }, ...extra });
  writeFileSync(file, [said(1, "first request"), said(2, "latest request"),
    said(3, [{ type: "tool_result", tool_use_id: "x", content: "ok" }]),
    said(4, "a subagent's prompt", { isSidechain: true })].join("\n"));
  assert.equal(parseClaudeFile(file)!.session.title, "first request");
  assert.equal(latestRequest("requests"), "latest request");
});
