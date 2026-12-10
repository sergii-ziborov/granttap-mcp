import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActivityEntry, SessionInfo } from "../../../../../../../../packages/protocol/schema";
import { appendClaudeActivity, claudeChildSummary } from "../..";
import { parseClaudeFile } from "../../parse";
import { latestRequest } from "../../../../../task-activities/latest-requests";

// On 10 December 2026 a chat on a PC showed the body of the workflow-authoring skill as the person's
// message, under the title "Workflow authorin…" and in the bar with the chat's latest request.
const skill = "# Workflow authoring reference\n\nA workflow structures work across many agents — "
  + "phases, pipelines and verification.";
const asked = "Review the branch with a workflow";

function row(seconds: number, fields: Record<string, unknown>): string {
  return JSON.stringify({ sessionId: "skilled", cwd: "/tmp", uuid: `row-${seconds}`,
    timestamp: new Date(seconds * 1_000).toISOString(), ...fields });
}

const person = row(1, { type: "user", message: { role: "user", content: asked } });
const call = row(2, { type: "assistant", message: { role: "assistant", content: [
  { type: "tool_use", id: "toolu_skill", name: "Skill", input: { skill: "workflow-authoring" } }] } });
const loaded = row(3, { type: "user", isMeta: true, turnCompanion: true, sourceToolUseID: "toolu_skill",
  message: { role: "user", content: [{ type: "text", text: skill }] } });
const reply = row(4, { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Started." }] } });

function chat(lines: string[]): ActivityEntry[] {
  const session = { sessionId: "skilled", agent: "claude", lastActivityAt: 4_000 } as SessionInfo;
  const out: ActivityEntry[] = [];
  appendClaudeActivity({ out, seen: new Set(), session, lines, observations: new Map() });
  return out;
}

test("a skill Claude Code loads into the chat is not a message from the person", () => {
  const entries = chat([person, call, loaded, reply]);
  assert.deepEqual(entries.filter(entry => entry.kind === "user").map(entry => entry.text), [asked]);
  assert.equal(entries.some(entry => entry.text.includes("Workflow authoring reference")), false);
});

test("a loaded skill neither names the chat nor becomes its latest request", t => {
  const root = mkdtempSync(join(tmpdir(), "granttap-claude-meta-rows-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "skilled.jsonl");
  writeFileSync(file, [loaded, person, call, loaded, reply].join("\n") + "\n");

  assert.equal(parseClaudeFile(file)!.session.title, asked);
  assert.equal(latestRequest("skilled"), asked);
  assert.equal(claudeChildSummary(file, "parent", [loaded, person]).title, asked);
});
