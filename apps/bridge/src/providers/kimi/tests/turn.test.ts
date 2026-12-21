import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createKimiSession, deliverToSession } from "../../../reply";
import { scanSessions } from "../../../sessions";
import { readTranscriptHistory } from "../../../transcript-history";
import { setSessionShellAllowed } from "../../../config";

const id = "session_6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";

/** A stand-in `kimi`: records its session in the index at once, as Kimi Code does, and names it only at the end. */
const FIXTURE = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
const id = ${JSON.stringify(id)};
const home = process.env.KIMI_CODE_HOME;
const say = value => console.log(JSON.stringify(value));
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { input += chunk });
process.stdin.on("end", () => {
  appendFileSync(join(__dirname, "calls.txt"), JSON.stringify({ args, input }) + "\\n");
  if (args[0] !== "-p" || args[1] !== "--stdin" || args[args.indexOf("--output-format") + 1] !== "stream-json") process.exit(2);
  say({ role: "meta", type: "system.version", version: "2.10.2" });
  if (input.startsWith("Synthetic occupied")) {
    say({ type: "error", code: "session_occupied", message: "Session is in use by another process." });
    process.exit(4);
  }
  if (input.startsWith("Synthetic signed out")) {
    process.stderr.write("No model configured. Run \`kimi\` and use /login to sign in.\\n");
    process.exit(1);
  }
  const resumed = args.includes("-S");
  if (resumed && args[args.indexOf("-S") + 1] !== id) process.exit(3);
  if (!resumed) appendFileSync(join(home, "session_index.jsonl"),
    JSON.stringify({ sessionId: id, sessionDir: join(home, "sessions", "wd", id), workDir: process.cwd() }) + "\\n");
  const expected = resumed ? "Synthetic follow-up" : "Synthetic new task";
  setTimeout(() => {
    require("node:fs").writeFileSync(join(__dirname, "printed"), "");
    say({ role: "assistant", content: "Reading", tool_calls: [{ type: "function", id: "t1",
      function: { name: "ReadFile", arguments: "{}" } }] });
    say({ role: "tool", tool_call_id: "t1", content: "ok" });
    say({ role: "assistant", content: expected + " done" });
    say({ role: "meta", type: "session.resume_hint", session_id: id, command: "kimi -r " + id });
  }, 1200);
});
`;

test("Kimi Code tasks open, persist, page and continue the exact conversation", async t => {
  const root = mkdtempSync(join(tmpdir(), "granttap-kimi-test-"));
  const exe = join(root, "kimi");
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  mkdirSync(join(root, "kimi-home"));
  const saved = Object.fromEntries(["GRANTTAP_CONFIG_DIR", "GRANTTAP_KIMI_BIN", "KIMI_CODE_HOME"]
    .map(name => [name, process.env[name]]));
  Object.assign(process.env, { GRANTTAP_CONFIG_DIR: join(root, "state"), GRANTTAP_KIMI_BIN: exe,
    KIMI_CODE_HOME: join(root, "kimi-home") });
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value == null) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(exe, FIXTURE, { mode: 0o755 });
  const attachment = [{ name: "notes.md", mimeType: "text/markdown", data: Buffer.from("Attachment fixture").toString("base64") }];
  const opened: { id: string; before: boolean }[] = [];
  const result = await createKimiSession("Synthetic new task", workspace, 10_000, attachment, "kimi-code/k3", "first",
    undefined, native => opened.push({ id: native, before: !existsSync(join(root, "printed")) }));
  assert.deepEqual(result, { ok: true, sessionId: id, text: "Synthetic new task done" });
  // The chat is linked while it still works, from Kimi Code's index, not only once its last line names it.
  assert.deepEqual(opened, [{ id, before: true }]);
  const calls = readFileSync(join(root, "calls.txt"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(calls[0].args[calls[0].args.indexOf("-m") + 1], "kimi-code/k3");
  assert.equal(calls[0].args.filter((arg: string) => arg === "--add-dir").length, 1);
  assert.ok(calls[0].input.startsWith("Synthetic new task"));
  assert.ok(!existsSync(calls[0].args[calls[0].args.indexOf("--add-dir") + 1]), "the staged files are removed after the turn");

  const session = scanSessions().sessions.find(row => row.sessionId === id);
  assert.ok(session);
  assert.equal(session.agent, "kimi");
  assert.equal(session.cwd, workspace);
  const first = readTranscriptHistory(session)?.entries ?? [];
  assert.deepEqual(first.map(row => row.kind), ["user", "tool", "final"]);
  assert.equal(first[1]?.toolName, "ReadFile");

  const resumed = await deliverToSession(session, "Synthetic follow-up", 10_000);
  assert.deepEqual(resumed, { ok: true, sessionId: id, text: "Synthetic follow-up done" });
  assert.deepEqual((readTranscriptHistory(session)?.entries ?? []).filter(row => row.kind === "user").map(row => row.text),
    ["Synthetic new task", "Synthetic follow-up"]);

  const occupied = await deliverToSession(session, "Synthetic occupied", 10_000);
  assert.ok(!occupied.ok && occupied.error.includes("already working"));
  const signedOut = await deliverToSession(session, "Synthetic signed out", 10_000);
  assert.ok(!signedOut.ok && signedOut.error.startsWith("Sign-in required for Kimi Code"), JSON.stringify(signedOut));

  const before = readTranscriptHistory(session)?.entries.length;
  setSessionShellAllowed(id, false);
  const held = await deliverToSession(session, "Must not be submitted", 10_000);
  assert.ok(!held.ok && held.error.includes("access rules that headless Kimi Code cannot enforce"));
  assert.equal(readTranscriptHistory(session)?.entries.length, before);
});

test("Kimi Code is asked to install before a task when it is missing", async t => {
  const saved = process.env.GRANTTAP_KIMI_BIN;
  process.env.GRANTTAP_KIMI_BIN = join(tmpdir(), "granttap-no-kimi-here");
  t.after(() => { if (saved == null) delete process.env.GRANTTAP_KIMI_BIN; else process.env.GRANTTAP_KIMI_BIN = saved; });
  const result = await createKimiSession("Anything", tmpdir(), 1_000);
  assert.deepEqual(result, { ok: false, error: "Install Kimi Code CLI on this computer before starting this task." });
});
