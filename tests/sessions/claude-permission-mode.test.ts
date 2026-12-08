import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseClaudeFile } from "../../apps/bridge/src/sessions/scan/claude/parse";
import { claudeTurnPermissionMode } from "../../apps/bridge/src/reply/process/provider-effort";

const at = new Date(Date.now() - 60_000).toISOString();
const turn = (entrypoint: string, permissionMode: string, extra: Record<string, unknown> = {}) => ({
  sessionId: "claude-mode", type: "user", timestamp: at, entrypoint, permissionMode,
  message: { role: "user", content: "go on" }, ...extra });

function modeOf(rows: unknown[]): string | undefined {
  const directory = mkdtempSync(join(tmpdir(), "granttap-claude-mode-"));
  try {
    const file = join(directory, "claude.jsonl");
    writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
    return parseClaudeFile(file)?.session?.computerPermissionMode;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// 2026-12-08: a chat in Bypass permissions in the Claude app on Windows, continued from the phone,
// ran in `default` and sent the phone an approval for every write.
test("a Claude chat reports the mode the person last chose on the computer, not GrantTap's runs", () => {
  assert.equal(modeOf([turn("claude-desktop", "bypassPermissions"), turn("sdk-cli", "default")]), "bypassPermissions",
    "a phone turn that ran without a flag does not turn the chat into one that asks");
  assert.equal(modeOf([turn("cli", "bypassPermissions"), turn("claude-desktop", "acceptEdits")]), "acceptEdits",
    "the latest choice on the computer counts");
  assert.equal(modeOf([turn("claude-desktop", "auto"), turn("claude-desktop", "plan", { isSidechain: true })]), "auto",
    "an agent inside the chat does not change the chat's mode");
  assert.equal(modeOf([turn("sdk-cli", "bypassPermissions")]), undefined, "a chat only run from GrantTap reports none");
  assert.equal(modeOf([turn("claude-desktop", "default"), turn("claude-desktop", "sideways")]), "default",
    "an unknown mode is ignored");
});

test("GrantTap's Claude turn runs in the phone's choice, else in the chat's mode on the computer", () => {
  const bypass = { computerPermissionMode: "bypassPermissions" as const };
  assert.equal(claudeTurnPermissionMode(undefined, bypass), "bypassPermissions");
  assert.equal(claudeTurnPermissionMode("acceptEdits", bypass), "acceptEdits", "the phone's own choice wins");
  assert.equal(claudeTurnPermissionMode("manual", bypass), "default",
    "an explicit Ask each time is sent as the mode every Claude Code accepts");
  assert.equal(claudeTurnPermissionMode(undefined, { computerPermissionMode: "default" }), undefined,
    "the computer's own default needs no flag");
  assert.equal(claudeTurnPermissionMode(undefined, {}), undefined);
  assert.equal(claudeTurnPermissionMode(undefined), undefined, "a new chat without a choice keeps Claude Code's default");
});
