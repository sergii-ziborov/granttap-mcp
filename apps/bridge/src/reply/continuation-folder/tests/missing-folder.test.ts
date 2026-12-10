import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deliverToSession } from "../..";

async function fakeAgent(t: test.TestContext, variable: string, root: string, script: string): Promise<void> {
  const path = join(root, `${variable}.mjs`);
  await writeFile(path, `#!/usr/bin/env node\n${script}\n`, { mode: 0o755 });
  const previous = process.env[variable];
  process.env[variable] = path;
  t.after(() => previous == null ? delete process.env[variable] : process.env[variable] = previous);
}

const chat = (agent: "claude" | "codex", cwd: string) => ({
  sessionId: `${agent}-folder-gone`, agent, cwd, state: "idle" as const,
  startedAt: 1, lastActivityAt: 1, tokensSession: 0, tokensLastTurn: 0,
});

test("a Claude chat whose last folder was deleted continues in the closest folder that still exists", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-folder-gone-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await fakeAgent(t, "GRANTTAP_CLAUDE_BIN", root,
    "process.stdout.write(JSON.stringify({ result: process.cwd(), session_id: 'claude-folder-gone' }));");
  const gone = join(root, "build-378", "export");
  await mkdir(gone, { recursive: true });
  await rm(join(root, "build-378"), { recursive: true });

  const result = await deliverToSession(chat("claude", gone), "What now?", 5_000);

  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (result.ok) assert.equal(result.text, await realpath(root));
});

test("a Codex chat whose last folder was deleted continues in the closest folder that still exists", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-folder-gone-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await fakeAgent(t, "GRANTTAP_CODEX_BIN", root, [
    "process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'codex-folder-gone' }) + '\\n');",
    "process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: process.cwd() } }) + '\\n');",
  ].join("\n"));

  const result = await deliverToSession(chat("codex", join(root, "removed-worktree")), "What now?", 5_000);

  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (result.ok) assert.equal(result.text, await realpath(root));
});

test("a chat whose folder exists keeps running there", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-folder-kept-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project");
  await mkdir(project);
  await fakeAgent(t, "GRANTTAP_CLAUDE_BIN", root,
    "process.stdout.write(JSON.stringify({ result: process.cwd(), session_id: 'claude-folder-kept' }));");

  const result = await deliverToSession(chat("claude", project), "Go on", 5_000);

  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (result.ok) assert.equal(result.text, await realpath(project));
});
