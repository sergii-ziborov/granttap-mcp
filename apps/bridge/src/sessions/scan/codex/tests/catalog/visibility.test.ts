import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { scanCodex } from "../..";

async function rolloutRoot(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "granttap-codex-catalog-"));
  const previous = process.env.GRANTTAP_CODEX_SESSIONS_DIR;
  process.env.GRANTTAP_CODEX_SESSIONS_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.GRANTTAP_CODEX_SESSIONS_DIR;
    else process.env.GRANTTAP_CODEX_SESSIONS_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const day = join(root, new Date().toISOString().slice(0, 10).replaceAll("-", "/"));
  await mkdir(day, { recursive: true });
  return day;
}

function row(type: string, payload: object): string {
  return JSON.stringify({ type, timestamp: new Date().toISOString(), payload }) + "\n";
}

function metadata(id: string): string {
  return row("session_meta", { id, source: "exec" });
}

function toolOutput(bytes: number): string {
  return row("response_item", { type: "function_call_output", output: "x".repeat(bytes) });
}

function request(...content: object[]): string {
  return row("response_item", { type: "message", role: "user", content });
}

test("a cold catalog finds the first request after inline image bytes", async (t) => {
  const day = await rolloutRoot(t);
  const path = join(day, "rollout-attachment.jsonl");
  const image = "a".repeat(480 * 1024);
  const tail = toolOutput(700 * 1024);
  await writeFile(path, metadata("attached-chat") + toolOutput(220 * 1024) + request(
    { type: "input_text", text: '<image name="screen">' },
    { type: "input_image", image_url: `data:image/jpeg;base64,${image}` },
    { type: "input_text", text: "</image>" },
    { type: "input_text", text: "Review the release screen" },
  ) + tail);
  await writeFile(join(day, "rollout-empty.jsonl"), metadata("empty-chat") + tail);

  const catalog = scanCodex().sessions;
  assert.equal(catalog.find(chat => chat.sessionId === "attached-chat")?.title, "Review the release screen");
  assert.equal(catalog.some(chat => chat.sessionId === "empty-chat"), false);
});

test("a growing rollout retains an observed request once it leaves both windows", async (t) => {
  const day = await rolloutRoot(t);
  const path = join(day, "rollout-grow.jsonl");
  const middle = toolOutput(3 * 1024 * 1024);
  await writeFile(path, metadata("growing-chat") + middle + request(
    { type: "input_text", text: "Check the background job" },
  ));
  assert.equal(scanCodex().sessions.find(chat => chat.sessionId === "growing-chat")?.title,
    "Check the background job");

  await appendFile(path, toolOutput(700 * 1024));
  assert.equal(scanCodex().sessions.find(chat => chat.sessionId === "growing-chat")?.title,
    "Check the background job");

  await writeFile(path, metadata("replacement-chat") + middle);
  assert.equal(scanCodex().sessions.some(chat => chat.sessionId === "replacement-chat"), false);
});
