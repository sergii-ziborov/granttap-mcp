import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAntigravitySession, deliverToSession } from "../../../reply";
import { scanSessions } from "../../../sessions";
import { readTranscriptHistory } from "../../../transcript-history";
import { setSessionShellAllowed } from "../../../config";
import { antigravityEvents } from "../events";
import { parseCLIModels } from "../../../provider-model-catalog/cli-models";

const id = "a0528a6e-002f-4e2b-98ab-d2a9b111589d";

test("Antigravity NDJSON ignores metadata and parses only complete, valid conversation events", () => {
  const seen: string[] = [];
  const write = antigravityEvents(row => seen.push(row.event));
  write('{"event":"init"}\n{"event":"step_up');
  write(`date","step_update":{"conversation_id":"${id}","step_type":"user_input","state":"DONE","step_index":0}}\n`);
  write('{"event":"result","result":{"conversation_id":"../unsafe","status":"SUCCESS"}}\n');
  assert.deepEqual(seen, ["step_update"]);
});


test("the native listing groups reasoning variants and preserves fixed-effort models", () => {
  const rows = parseCLIModels([
    "Fetching available models...",
    "gemini-4-neon-high\tGemini 4 Neon (High)",
    "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
    "gemini-4-neon-low\tGemini 4 Neon (Low)",
    "claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)",
    "gemini-pro-orchestrator\tOrchestrator (Carbon)",
    "unknown model",
  ].join("\n"), "antigravity", "fixture", 10);
  assert.deepEqual(rows.map(row => [row.modelId, row.label, row.supportedEfforts]), [
    ["gemini-4-neon", "Gemini 4 Neon", ["low", "high", "xhigh"]],
    ["claude-opus-5-5", "Claude Opus 5.5", ["medium"]],
    ["gemini-pro-orchestrator", "Orchestrator (Carbon)", []],
  ]);
  assert.ok(rows.every(row => row.provider === "antigravity"));
});

test("normal task routes open, persist, page and continue the exact Antigravity conversation", async t => {
  const root = mkdtempSync(join(tmpdir(), "granttap-antigravity-test-"));
  const exe = join(root, "agy");
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const prev = process.env.GRANTTAP_CONFIG_DIR, prevBinary = process.env.GRANTTAP_ANTIGRAVITY_BIN;
  process.env.GRANTTAP_CONFIG_DIR = join(root, "state");
  process.env.GRANTTAP_ANTIGRAVITY_BIN = exe;
  t.after(() => {
    if (prev == null) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = prev;
    if (prevBinary == null) delete process.env.GRANTTAP_ANTIGRAVITY_BIN; else process.env.GRANTTAP_ANTIGRAVITY_BIN = prevBinary;
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(exe, `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
const resumed = args.includes("--conversation");
const id = ${JSON.stringify(id)};
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { input += chunk });
process.stdin.on("end", () => {
  const prompt = JSON.parse(input);
  if (prompt.message.content === "Synthetic approval denial") {
    console.log(JSON.stringify({event:"step_update",step_update:{conversation_id:id,step_type:"tool",
      state:"ERROR",step_index:0,tool_name:"write_file",tool_info:{error:{message:"permission check failed"}}}}));
    console.log(JSON.stringify({event:"result",result:{conversation_id:id,status:"SUCCESS",response:""}}));
    return;
  }
  if (prompt.message.content === "Synthetic allow all") {
    if (!args.includes("--dangerously-skip-permissions") || args.includes("--mode") || !args.includes("--sandbox")) process.exit(1);
    console.log(JSON.stringify({event:"result",result:{conversation_id:id,status:"SUCCESS",response:"Allowed"}}));
    return;
  }
  const expected = resumed ? "Synthetic follow-up" : "Synthetic new task";
  const attachmentDirectory = args[args.indexOf("--add-dir") + 1];
  const name = resumed ? "follow up.txt" : "Pasted text 1.md";
  const file = join(attachmentDirectory, "1-" + name);
  appendFileSync(join(__dirname, "stages.txt"), attachmentDirectory + "\\n");
  if (typeof prompt.message.content !== "string" || !prompt.message.content.startsWith(expected + "\\n\\n")
    || !prompt.message.content.includes(file) || readFileSync(file, "utf8") !== "Attachment fixture"
    || args.filter(arg => arg === "--add-dir").length !== 1 || args.includes("--dangerously-skip-permissions")
    || args.includes(expected) || !args.includes("--sandbox")
    || args[args.indexOf("--model") + 1] !== "gemini-4-neon"
    || args[args.indexOf("--mode") + 1] !== (resumed ? "accept-edits" : "auto")
    || args[args.indexOf("--effort") + 1] !== (resumed ? "low" : "high")
    || resumed && args[args.indexOf("--conversation") + 1] !== id) process.exit(1);
  const step = (step_index, step_type, extra = {}) => console.log(JSON.stringify({event:"step_update",
    step_update: {conversation_id:id, state:"DONE", step_index, step_type, ...extra}}));
  step(0,"user_input"); step(1,"tool",{tool_name:"read_file"}); step(2,"agent_response",{text_delta:expected + " done"});
  console.log(JSON.stringify({event:"result",result:{conversation_id:id,status:"SUCCESS",response:expected + " done",
    usage:{total_tokens: resumed ? 20 : 10}}}));
});
`, { mode: 0o755 });
  const attachment = (name: string, mimeType: string) => [{ name, mimeType,
    data: Buffer.from("Attachment fixture").toString("base64") }];
  const opened: string[] = [];
  const result = await createAntigravitySession("Synthetic new task", workspace, 10_000,
    attachment("Pasted text 1.md", "text/markdown"), "gemini-4-neon", "first",
    "high", native => opened.push(native), "auto");
  assert.deepEqual(result, { ok: true, sessionId: id, text: "Synthetic new task done" });
  assert.deepEqual(opened, [id]);
  const session = scanSessions().sessions.find(row => row.sessionId === id);
  assert.ok(session);
  assert.equal(session.agent, "antigravity");
  assert.equal(session.tokensSession, 10);
  assert.equal(readTranscriptHistory(session)?.entries.at(-1)?.kind, "final");

  const resumed = await deliverToSession(session, "Synthetic follow-up", 10_000, attachment("follow up.txt", "text/plain"),
    { permissionMode: "acceptEdits", effort: "low" });
  assert.deepEqual(resumed, { ok: true, sessionId: id, text: "Synthetic follow-up done" });
  const entries = readTranscriptHistory(session)?.entries ?? [];
  assert.deepEqual(entries.filter(row => row.kind === "user").map(row => row.text),
    ["Synthetic new task", "Synthetic follow-up"]);
  assert.deepEqual(entries.filter(row => row.kind === "user").map(row => row.attachments),
    [["Pasted text 1.md"], ["follow up.txt"]]);
  const stages = readFileSync(join(root, "stages.txt"), "utf8").trim().split("\n");
  assert.equal(new Set(stages).size, 2);
  assert.ok(stages.every(stage => !existsSync(stage)));
  assert.equal(scanSessions().sessions.find(row => row.sessionId === id)?.tokensSession, 30);

  const denied = await deliverToSession(session, "Synthetic approval denial", 10_000, [], { permissionMode: "auto" });
  assert.ok(!denied.ok && denied.error.includes("required approval"));
  // 2026-12-12: "Allow all actions" lets Antigravity approve every action itself, still in its terminal sandbox.
  const allowed = await deliverToSession(session, "Synthetic allow all", 10_000, [], { permissionMode: "bypassPermissions" });
  assert.deepEqual(allowed, { ok: true, sessionId: id, text: "Allowed" });
  const afterDenial = readTranscriptHistory(session)?.entries.length;

  setSessionShellAllowed(id, false);
  const held = await deliverToSession(session, "Must not be submitted", 10_000);
  assert.ok(!held.ok && held.error.includes("access rules"));
  assert.equal(readTranscriptHistory(session)?.entries.length, afterDenial);
});
