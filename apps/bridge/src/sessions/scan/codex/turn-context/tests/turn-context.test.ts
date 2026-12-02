import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { latestCodexTurnSettings } from "..";

const settings = (model: string, effort: string) => JSON.stringify({ timestamp: "2026-12-01T10:00:00Z", type: "turn_context",
  payload: { model, effort, cwd: "/repo", sandbox_policy: { type: "danger-full-access" }, summary: "auto" } }) + "\n";
const filler = (bytes: number) => JSON.stringify({ type: "response_item", payload: { type: "message", text: "x".repeat(bytes) } }) + "\n";

test("a long rollout's latest settings row is found far behind its tail, and later rows from what is appended", () => {
  const dir = mkdtempSync(join(tmpdir(), "granttap-codex-settings-"));
  try {
    const file = join(dir, "rollout.jsonl");
    // The first row lies past a 128 KB head, the latest one megabytes before the end and across a 1 MB chunk edge.
    writeFileSync(file, filler(200_000) + settings("gpt-6.1-sol", "high") + filler(1_048_000)
      + settings("gpt-6.2-sol", "xhigh") + filler(3_500_000));
    const first = latestCodexTurnSettings(file, statSync(file).size);
    assert.deepEqual([first?.model, first?.effort, first?.sandbox_policy?.type], ["gpt-6.2-sol", "xhigh", "danger-full-access"]);
    appendFileSync(file, filler(10_000) + settings("gpt-6.3", "medium").slice(0, 40));
    const partial = latestCodexTurnSettings(file, statSync(file).size);
    assert.equal(partial?.model, "gpt-6.2-sol", "a row still being written does not count yet");
    appendFileSync(file, settings("gpt-6.3", "medium").slice(40) + filler(100));
    const later = latestCodexTurnSettings(file, statSync(file).size);
    assert.deepEqual([later?.model, later?.effort], ["gpt-6.3", "medium"], "the row finished after the last look is read");
    assert.equal(latestCodexTurnSettings(file, statSync(file).size)?.model, "gpt-6.3");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a rollout without a settings row, or one that cannot be read, shows none", () => {
  const dir = mkdtempSync(join(tmpdir(), "granttap-codex-settings-none-"));
  try {
    const file = join(dir, "rollout.jsonl");
    writeFileSync(file, filler(2_000) + '{"type":"turn_context","payload":{"model":\n');
    assert.equal(latestCodexTurnSettings(file, statSync(file).size), undefined);
    assert.equal(latestCodexTurnSettings(join(dir, "missing.jsonl"), 10), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
