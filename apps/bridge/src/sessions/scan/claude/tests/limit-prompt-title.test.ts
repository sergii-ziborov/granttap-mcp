import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseClaudeFile } from "../parse";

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
