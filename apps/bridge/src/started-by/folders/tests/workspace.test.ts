import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createClaudeLineageCalls, type LineageFact } from "../../facts";
import { promptLead } from "../../headless";
import { startedByParents } from "../../attach";
import { forgetRunFolders, runFolder } from "..";
import { AT, BATCH_REQUEST, lessonartRows } from "./lessonart";

const START = Date.parse("2026-11-17T09:56:50.169Z");
const NOW = START + 60 * 60_000;

test("a workspace of checkouts, or a folder right in the home folder, is no folder made for runs", () => {
  forgetRunFolders();
  const root = mkdtempSync(join(tmpdir(), "granttap-workspace-"));
  const home = mkdtempSync(join(homedir(), "granttap-dev-like-"));
  try {
    const dev = join(root, "dev"), run = join(root, "art-batch");
    mkdirSync(join(dev, "pythilo", ".git"), { recursive: true });
    mkdirSync(join(dev, "notes"), { recursive: true });
    mkdirSync(run, { recursive: true });
    assert.equal(runFolder(dev), false, "a folder holding repositories, like ~/dev");
    assert.equal(runFolder(run), true, "a plain folder a chat made for its runs");
    assert.equal(runFolder(home), false, "a folder directly in the home folder");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    forgetRunFolders();
  }
});

test("a chat started for the phone's New Task is nobody's child, whatever a transcript says", () => {
  forgetRunFolders();
  const folder = mkdtempSync(join(tmpdir(), "granttap-phone-task-"));
  try {
    const calls = createClaudeLineageCalls();
    for (const row of lessonartRows(folder, START, "parent-chat-0001")) calls.add(row);
    const parent: LineageFact = { agent: "claude", sessionId: "parent-chat-0001", cwd: "/Users/me/dev/lessons",
      startedAt: START - 3_600_000, calls: calls.snapshot(), launches: calls.launches() };
    const child = (id: string): LineageFact => ({ agent: "codex", sessionId: id, cwd: folder, startedAt: START + AT.grok,
      headless: true, prompt: promptLead(`${BATCH_REQUEST}\n\nImage 1: save to ${folder}/png/u1.png`) });
    const links = startedByParents([parent, child("batch-run-0001"), child("phone-task-001")], NOW,
      new Set(["phone-task-001"]));
    assert.equal(links.get("codex\0batch-run-0001")?.parent.sessionId, "parent-chat-0001", "the chat's own run stays its");
    assert.equal(links.get("codex\0phone-task-001"), undefined, "a New Task from the phone is not");
    const later = startedByParents([parent, child("batch-run-0001")], NOW, new Set(["batch-run-0001"]));
    assert.equal(later.get("codex\0batch-run-0001"), undefined, "a link read before is let go once the phone's task is known");
  } finally {
    rmSync(folder, { recursive: true, force: true });
    forgetRunFolders();
  }
});
