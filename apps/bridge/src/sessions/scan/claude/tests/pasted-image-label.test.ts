import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActivityEntry, SessionInfo } from "../../../../../../../packages/protocol/schema";
import { appendClaudeActivity, claudeChildSummary } from "..";
import { parseClaudeFile } from "../parse";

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
