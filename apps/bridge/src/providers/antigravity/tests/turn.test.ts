import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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


test("only Gemini model slugs reported by the installed CLI are advertised", () => {
  const rows = parseCLIModels("gemini-4-neon-high\tGemini 4 Neon (High)\nunknown model", "antigravity", "fixture", 10);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.modelId, "gemini-4-neon-high");
  assert.equal(rows[0]?.provider, "antigravity");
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
const args = process.argv.slice(2);
const resumed = args.includes("--conversation");
const id = ${JSON.stringify(id)};
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { input += chunk });
process.stdin.on("end", () => {
  const prompt = JSON.parse(input);
  const expected = resumed ? "Synthetic follow-up" : "Synthetic new task";
  if (prompt.message.content !== expected || args.includes(expected) || !args.includes("--sandbox")
    || resumed && args[args.indexOf("--conversation") + 1] !== id) process.exit(1);
  const step = (step_index, step_type, extra = {}) => console.log(JSON.stringify({event:"step_update",
    step_update: {conversation_id:id, state:"DONE", step_index, step_type, ...extra}}));
  step(0,"user_input"); step(1,"tool",{tool_name:"read_file"}); step(2,"agent_response",{text_delta:expected + " done"});
  console.log(JSON.stringify({event:"result",result:{conversation_id:id,status:"SUCCESS",response:expected + " done",
    usage:{total_tokens: resumed ? 20 : 10}}}));
});
`, { mode: 0o755 });
  const opened: string[] = [];
  const result = await createAntigravitySession("Synthetic new task", workspace, 10_000, [], undefined, "first",
    undefined, native => opened.push(native));
  assert.deepEqual(result, { ok: true, sessionId: id, text: "Synthetic new task done" });
  assert.deepEqual(opened, [id]);
  const session = scanSessions().sessions.find(row => row.sessionId === id);
  assert.ok(session);
  assert.equal(session.agent, "antigravity");
  assert.equal(session.tokensSession, 10);
  assert.equal(readTranscriptHistory(session)?.entries.at(-1)?.kind, "final");

  const resumed = await deliverToSession(session, "Synthetic follow-up", 10_000);
  assert.deepEqual(resumed, { ok: true, sessionId: id, text: "Synthetic follow-up done" });
  const entries = readTranscriptHistory(session)?.entries ?? [];
  assert.deepEqual(entries.filter(row => row.kind === "user").map(row => row.text),
    ["Synthetic new task", "Synthetic follow-up"]);
  assert.equal(scanSessions().sessions.find(row => row.sessionId === id)?.tokensSession, 30);

  setSessionShellAllowed(id, false);
  const held = await deliverToSession(session, "Must not be submitted", 10_000);
  assert.ok(!held.ok && held.error.includes("access rules"));
  assert.equal(readTranscriptHistory(session)?.entries.length, entries.length);
});
