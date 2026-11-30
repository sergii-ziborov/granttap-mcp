import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { transcriptParent } from "../attach";
import { createClaudeLineageCalls, createCodexLineageCalls, type LineageFact } from "../facts";
import { promptLead } from "../headless";
import { parseClaudeFile } from "../../sessions/scan/claude/parse";

const T0 = Date.parse("2026-11-17T01:46:12.000Z");
const NOW = T0 + 60 * 60_000;
const PARENT = "38034755-03a1-429d-8db6-2aa351e64a0b";
const iso = (at: number) => new Date(at).toISOString();
const TEMPLATE = "Use your image_gen tool to generate one editorial illustration for a blog article about job search:";

/** A Claude chat that ran a loop of `codex exec` in the background, then one more in the foreground. */
function claudeParent(): LineageFact {
  const calls = createClaudeLineageCalls();
  const rows = [
    { type: "assistant", timestamp: iso(T0), message: { content: [{ type: "tool_use", id: "toolu_loop", name: "Bash",
      input: { run_in_background: true, command: `cd /tmp/blogart && for topic in "$@"; do\n  codex exec "${TEMPLATE} $topic. Save it as a PNG." ; done` } }] } },
    { type: "user", timestamp: iso(T0 + 600), toolUseResult: { backgroundTaskId: "b7x1q2w3e" },
      message: { content: [{ type: "tool_result", tool_use_id: "toolu_loop", content: "Command running in background with ID: b7x1q2w3e" }] } },
    { type: "assistant", timestamp: iso(T0 + 20_000), message: { content: [{ type: "tool_use", id: "toolu_ls", name: "Bash", input: { command: "ls /tmp/blogart" } }] } },
    { type: "queue-operation", operation: "enqueue", timestamp: iso(T0 + 586_000),
      content: "<task-notification>\n<task-id>b7x1q2w3e</task-id>\n<tool-use-id>toolu_loop</tool-use-id>\n<status>completed</status>\n</task-notification>" },
    { type: "user", timestamp: iso(T0 + 586_100), message: { content: "<task-notification><tool-use-id>toolu_loop</tool-use-id><status>completed</status></task-notification>" } },
    { type: "assistant", timestamp: iso(T0 + 630_000), message: { content: [{ type: "tool_use", id: "toolu_one", name: "Bash",
      input: { command: `codex exec "Use your image_gen tool to generate a wide banner of a lighthouse at dusk over a calm sea, no text."` } }] } },
    { type: "user", timestamp: iso(T0 + 744_000), message: { content: [{ type: "tool_result", tool_use_id: "toolu_one", content: "done" }] } },
  ];
  for (const row of rows) calls.add(row);
  return { agent: "claude", sessionId: PARENT, cwd: "/Users/me/dev/applydjin", startedAt: T0 - 3_600_000, calls: calls.snapshot() };
}

function child(id: string, at: number, prompt: string, extra: Partial<LineageFact> = {}): LineageFact {
  return { agent: "codex", sessionId: id, cwd: "/tmp/blogart", startedAt: at, headless: true, prompt: promptLead(prompt), ...extra };
}

test("the transcript shows each command's window, a background one until Claude's notification", () => {
  const { calls } = claudeParent();
  assert.deepEqual(calls?.map((call) => [call.targets, call.startedAt - T0, call.endedAt! - T0]),
    [[["codex"], 0, 586_000], [["codex"], 630_000, 744_000]], "a command that starts no provider is not kept");
  assert.ok(calls![0]!.command.startsWith("cd /tmp/blogart && for topic in $@; do codex exec Use your image_gen tool"));
});

test("a child is matched to the chat whose running command carried its request, templated or whole", () => {
  const parent = claudeParent();
  const templated = child("01a1e72e-e724-7e42-b71b-646abde999a3", T0 + 1_700,
    `${TEMPLATE} a candidate reading a rejection letter at a kitchen table. Save it as a PNG.`);
  const later = child("01a1e737-52d5-7403-a832-e54fb152f860", T0 + 553_000, `${TEMPLATE} a handshake. Save it as a PNG.`);
  const whole = child("01a1e738-89aa-71f0-8d65-f85cf9e446e4", T0 + 632_000,
    "Use your image_gen tool to generate a wide banner of a lighthouse at dusk over a calm sea, no text.");
  for (const item of [templated, later, whole]) {
    assert.deepEqual(transcriptParent(item, [parent, item], NOW), { agent: "claude", sessionId: PARENT }, item.sessionId);
  }
});

test("a similar request outside the command's window, a short one, or one on another computer is not matched", () => {
  const parent = claudeParent();
  const prompt = `${TEMPLATE} a handshake. Save it as a PNG.`;
  const cases: Array<[string, LineageFact]> = [
    ["started before the command", child("before-the-loop-01", T0 - 60_000, prompt)],
    ["started after the loop finished", child("after-the-loop-001", T0 + 586_000 + 30_000, prompt)],
    ["short request", child("short-request-0001", T0 + 2_000, "Use your image_gen tool")],
    ["another computer", child("elsewhere-00000001", T0 + 2_000, prompt, { computerId: "other-mac" })],
    ["a person's own session", child("typed-by-a-person", T0 + 2_000, prompt, { headless: false })],
    ["another provider", child("grok-run-00000001", T0 + 2_000, prompt, { agent: "grok" })],
    ["a different request", child("different-req-001", T0 + 2_000, "Use your image_gen tool to draw a different picture of the sea entirely")],
    ["too old to look for", child("long-ago-00000001", T0 + 2_000, prompt)],
  ];
  for (const [label, item] of cases) {
    const now = label === "too old to look for" ? T0 + 3 * 24 * 60 * 60_000 : NOW;
    assert.equal(transcriptParent(item, [parent, item], now), undefined, label);
  }
});

test("a child two chats could have started, or one that would name itself, is left unlinked", () => {
  const parent = claudeParent();
  const twin: LineageFact = { ...parent, sessionId: "another-chat-running-the-same-loop" };
  const item = child("01a1e72e-e724-7e42-b71b-646abde999a3", T0 + 1_700, `${TEMPLATE} a desk. Save it as a PNG.`);
  assert.equal(transcriptParent(item, [parent, twin, item], NOW), undefined);
  const self: LineageFact = { ...parent, agent: "codex", sessionId: item.sessionId, startedAt: item.startedAt, headless: true, prompt: item.prompt };
  assert.equal(transcriptParent(self, [self], NOW), undefined, "a session is never its own parent");
  const younger: LineageFact = { ...parent, startedAt: item.startedAt + 1 };
  assert.equal(transcriptParent(item, [younger, item], NOW), undefined, "a parent exists before its child");
});

test("a Codex chat's command is read from exec_command, shell and code-mode exec calls until their output", () => {
  const calls = createCodexLineageCalls();
  const at = (offset: number) => iso(T0 + offset);
  calls.add({ type: "response_item", timestamp: at(0), payload: { type: "function_call", name: "exec_command", call_id: "c1",
    arguments: JSON.stringify({ cmd: `claude -p "Summarise the release notes for the next version in three short bullet points"`, workdir: "/tmp/x" }) } });
  calls.add({ type: "response_item", timestamp: at(5_000), payload: { type: "function_call_output", call_id: "c1", output: "ok" } });
  calls.add({ type: "response_item", timestamp: at(6_000), payload: { type: "custom_tool_call", name: "exec", call_id: "c2",
    input: `await tools.exec_command({cmd: "grok -p \\"Draw a lighthouse at dusk over a calm sea with gulls overhead\\""})` } });
  calls.add({ type: "response_item", timestamp: at(7_000), payload: { type: "custom_tool_call_output", call_id: "c2",
    output: [{ type: "input_text", text: "Process running with session ID 41" }] } });
  calls.add({ type: "response_item", timestamp: at(8_000), payload: { type: "function_call", name: "shell", call_id: "c3",
    arguments: JSON.stringify({ command: ["bash", "-lc", "codex exec 'Write a limerick about tests'"] }) } });
  calls.add({ type: "response_item", timestamp: at(9_000), payload: { type: "function_call", name: "exec_command", call_id: "c4",
    arguments: JSON.stringify({ cmd: "git status" }) } });
  calls.add({ type: "response_item", timestamp: at(9_500), payload: { type: "function_call", name: "exec_command", call_id: "c5", arguments: "{" } });
  assert.deepEqual(calls.snapshot().map((call) => [call.targets, call.startedAt - T0, call.endedAt === undefined ? "open" : call.endedAt - T0]),
    [[["claude"], 0, 5_000], [["grok"], 6_000, "open"], [["codex"], 8_000, "open"]],
    "a process still running keeps its call open; a command that starts no provider is not kept");
  const parent: LineageFact = { agent: "codex", sessionId: "codex-parent-0001", startedAt: T0 - 1_000, calls: calls.snapshot() };
  const grok: LineageFact = { agent: "grok", sessionId: "grok-child-000001", startedAt: T0 + 60_000, headless: true,
    prompt: promptLead("Draw a lighthouse at dusk over a calm sea with gulls overhead") };
  assert.deepEqual(transcriptParent(grok, [parent, grok], T0 + 120_000), { agent: "codex", sessionId: "codex-parent-0001" },
    "a call still running is open for its child");
});

test("a script that reads its request from a file names that file, and the child is matched to the chat by it", (t) => {
  // On 30 November 2026 a chat started three `claude -p` runs from a Python script reading each prompt from /tmp,
  // and the phone listed them on their own.
  const folder = mkdtempSync(join(tmpdir(), "granttap-prompt-file-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const request = "Обнови Cortex Loom на свежие версии Weavatrix, которые вышли сегодня, и прогони все проверки репозитория.";
  writeFileSync(join(folder, "ask.txt"), request + "\nДальше подробности.\n");
  const calls = createClaudeLineageCalls();
  for (const row of [
    { type: "assistant", timestamp: iso(T0), message: { content: [{ type: "tool_use", id: "toolu_py", name: "Bash", input: {
      command: `cd ~/dev/cortex-loom && python3 -I -c 'import os, subprocess\nprompt = open("${folder}/ask.txt").read()\n`
        + `subprocess.Popen([os.path.expanduser("~/.local/bin/claude"), "-p", prompt, "--output-format", "json"], start_new_session=True)'` } }] } },
    { type: "user", timestamp: iso(T0 + 2_000), message: { content: [{ type: "tool_result", tool_use_id: "toolu_py", content: "started" }] } },
  ]) calls.add(row);
  const parent: LineageFact = { agent: "claude", sessionId: PARENT, cwd: "/Users/me/dev", startedAt: T0 - 3_600_000, calls: calls.snapshot() };
  assert.deepEqual(parent.calls?.map((call) => call.targets), [["claude"]], "a provider path wrapped in a call still starts it");
  const run = { ...child("5340413a-f7a5-4543-8c6b-fb33dd8cc0bd", T0 + 1_500, request), agent: "claude" as const };
  assert.deepEqual(transcriptParent(run, [parent, run], NOW), { agent: "claude", sessionId: PARENT });
  const other = { ...child("6340413a-f7a5-4543-8c6b-fb33dd8cc0bd", T0 + 1_500, "A different request about the engine and its vendored analyzer crate."),
    agent: "claude" as const };
  assert.equal(transcriptParent(other, [parent, other], NOW), undefined, "a file that holds another request links nothing");
});

test("a run a subagent started is matched to the subagent's chat", (t) => {
  // On 30 November 2026 thirteen pictures a subagent made with `codex exec` stood apart on the phone.
  const folder = mkdtempSync(join(tmpdir(), "granttap-subagent-lineage-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const chat = "f15f2ebf-c840-46a0-89cb-dc5c647ab569";
  const request = "Use your built-in image generation tool to create one wide 16:9 landscape editorial illustration of a card drawer.";
  writeFileSync(join(folder, `${chat}.jsonl`), [
    { type: "user", sessionId: chat, cwd: "/Users/me/dev", timestamp: iso(T0 - 60_000), entrypoint: "sdk-cli",
      message: { role: "user", content: "Write five articles with pictures" } },
    { type: "assistant", sessionId: chat, cwd: "/Users/me/dev", timestamp: iso(T0 - 59_000),
      message: { role: "assistant", content: [{ type: "text", text: "Starting a writer." }] } },
  ].map((row) => JSON.stringify(row)).join("\n") + "\n");
  mkdirSync(join(folder, chat, "subagents"), { recursive: true });
  writeFileSync(join(folder, chat, "subagents", "agent-a1b2c3.jsonl"), [
    { type: "assistant", sessionId: chat, isSidechain: true, agentId: "a1b2c3", timestamp: iso(T0), message: { role: "assistant",
      content: [{ type: "tool_use", id: "toolu_art", name: "Bash", input: { command: `cd /tmp/site-art && codex exec -C /tmp/site-art/notes "${request}"` } }] } },
    { type: "user", sessionId: chat, isSidechain: true, agentId: "a1b2c3", timestamp: iso(T0 + 90_000), message: { role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_art", content: "saved" }] } },
  ].map((row) => JSON.stringify(row)).join("\n") + "\n");
  const parent = parseClaudeFile(join(folder, `${chat}.jsonl`))!.lineage!;
  assert.deepEqual(parent.calls?.map((call) => call.targets), [["codex"]], "the subagent's command is the chat's");
  const art = child("01a22dc8-0000-7000-8000-000000000001", T0 + 2_000, request);
  assert.deepEqual(transcriptParent(art, [{ ...parent, startedAt: T0 - 120_000 }, art], NOW), { agent: "claude", sessionId: chat });
});
