import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseClaudeFile } from "../../parse";

const SESSION = "claude-waits";
const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const row = (type: string, offsetMs: number, message?: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ sessionId: SESSION, type, timestamp: at(offsetMs), message, ...extra });
const launch = (offsetMs: number, id: string, name = "Bash", input: Record<string, unknown> = { run_in_background: true }) =>
  row("assistant", offsetMs, { role: "assistant", stop_reason: "tool_use",
    content: [{ type: "tool_use", id, name, input: { command: "synthetic", ...input } }] });
const result = (offsetMs: number, id: string, text: string, extra: Record<string, unknown> = {}) =>
  row("user", offsetMs, { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text, ...extra }] });
const ended = (offsetMs: number) =>
  row("assistant", offsetMs, { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Waiting for the gate." }] });
const notification = (offsetMs: number, tags: string) =>
  row("queue-operation", offsetMs, undefined, { operation: "enqueue", content: `<task-notification>\n${tags}\n</task-notification>` });

function transcript(rows: string[]): { file: string; done: () => void } {
  const directory = mkdtempSync(join(tmpdir(), "granttap-claude-waits-"));
  const file = join(directory, `${SESSION}.jsonl`);
  writeFileSync(file, rows.join("\n") + "\n");
  return { file, done: () => rmSync(directory, { recursive: true, force: true }) };
}

test("a turn that ended with its background command still running waits on it, not on the person", () => {
  const log = transcript([
    row("user", -60_000, { role: "user", content: "Synthetic request" }),
    launch(-50_000, "toolu_gate"),
    result(-49_000, "toolu_gate", "Command running in background with ID: bgate1. Output is being written to: /tmp/x"),
    ended(-48_000),
  ]);
  try {
    const waiting = parseClaudeFile(log.file)?.session;
    assert.equal(waiting?.state, "idle");
    assert.equal(waiting?.backgroundTasks, 1, "the chat resumes itself when the gate finishes");
    appendFileSync(log.file, notification(-2_000,
      "<task-id>bgate1</task-id>\n<tool-use-id>toolu_gate</tool-use-id>\n<status>completed</status>") + "\n");
    appendFileSync(log.file, ended(-1_000) + "\n");
    const done = parseClaudeFile(log.file)?.session;
    assert.equal(done?.state, "idle");
    assert.equal(done?.backgroundTasks, undefined, "its notification arrived, so nothing is outstanding");
  } finally { log.done(); }
});

test("a notification a subagent took after the turn ended leaves the chat waiting on its agents", () => {
  const removed = (offsetMs: number, tags: string) => row("queue-operation", offsetMs, undefined,
    { operation: "remove", reason: "absorbed_mid_turn", content: `<task-notification>\n${tags}\n</task-notification>` });
  const log = transcript([
    row("user", -15 * 60_000, { role: "user", content: "Synthetic request" }),
    launch(-14 * 60_000, "toolu_agent", "Agent", {}),
    result(-14 * 60_000 + 500, "toolu_agent", "Async agent launched successfully.\nagentId: a1b2c3d4 (internal)"),
    ended(-13 * 60_000),
    // A command the subagent started in the background finished; the subagent took its notification.
    notification(-9 * 60_000, "<task-id>bsub1</task-id>\n<tool-use-id>toolu_sub</tool-use-id>\n<status>completed</status>"),
    removed(-6 * 60_000, "<task-id>bsub1</task-id>\n<tool-use-id>toolu_sub</tool-use-id>\n<status>completed</status>"),
  ]);
  try {
    const session = parseClaudeFile(log.file)?.session;
    assert.equal(session?.state, "idle");
    assert.equal(session?.backgroundTasks, 1, "the agent still works; the chat must not look free to compact or automate");
  } finally { log.done(); }
});

test("a stopped task, a foreground agent, a failed launch and an expired command leave nothing outstanding", () => {
  const log = transcript([
    launch(-30_000, "toolu_agent", "Agent", {}),
    result(-29_000, "toolu_agent", "Async agent launched successfully. agentId: a1b2c3d4 (internal)"),
    notification(-20_000, "<task-id>a1b2c3d4</task-id>\n<status>stopped</status>"),
    launch(-19_000, "toolu_sync", "Agent", {}),
    result(-18_000, "toolu_sync", "The subagent finished: synthetic answer."),
    launch(-17_000, "toolu_broken"),
    result(-16_000, "toolu_broken", "Command running in background with ID: bbroken.", { is_error: true }),
    launch(-31 * 60_000, "toolu_old"),
    result(-31 * 60_000 + 500, "toolu_old", "Command running in background with ID: bold."),
    launch(-15_000, "toolu_side"),
    result(-14_000, "toolu_side", "Command running in background with ID: bside.", {}),
    ended(-1_000),
  ].map(line => line.includes("toolu_side") ? line.replace('"type":"', '"isSidechain":true,"type":"') : line));
  try {
    const session = parseClaudeFile(log.file)?.session;
    assert.equal(session?.state, "idle");
    assert.equal(session?.backgroundTasks, undefined);
  } finally { log.done(); }
});

test("a turn cut off by the subscription limit says when the limit resets, until the next prompt", () => {
  const resetsAt = Math.floor((Date.now() + 2 * 3_600_000) / 1_000);
  const log = transcript([
    row("user", -10_000, { role: "user", content: "Synthetic request" }),
    row("assistant", -5_000, { role: "assistant", model: "<synthetic>", stop_reason: "stop_sequence",
      content: [{ type: "text", text: "You've hit your 5-hour limit · resets 12:30pm" }] },
    { isApiErrorMessage: true, error: "rate_limit", apiError: "usage_limit_reached", apiErrorStatus: 429,
      quotaLimits: { status: "rejected", resetsAt, rateLimitType: "five_hour" } }),
  ]);
  try {
    const limited = parseClaudeFile(log.file)?.session;
    assert.equal(limited?.state, "idle");
    assert.deepEqual(limited?.usageLimit, { resetsAt: resetsAt * 1_000, window: "five_hour" });
    appendFileSync(log.file, row("user", -1_000, { role: "user", content: "Synthetic follow-up" }) + "\n");
    const resumed = parseClaudeFile(log.file)?.session;
    assert.equal(resumed?.state, "working");
    assert.equal(resumed?.usageLimit, undefined, "a new turn is no longer the limited one");
  } finally { log.done(); }
});

test("a transient overload is not a subscription limit", () => {
  const log = transcript([
    row("assistant", -5_000, { role: "assistant", model: "<synthetic>", stop_reason: "stop_sequence",
      content: [{ type: "text", text: "API Error: 429 rate_limit" }] },
    { isApiErrorMessage: true, error: "rate_limit", apiErrorStatus: 429 }),
  ]);
  try { assert.equal(parseClaudeFile(log.file)?.session.usageLimit, undefined); }
  finally { log.done(); }
});

test("a limit that reset more than an hour ago is no longer something the chat waits on", () => {
  const resetsAt = Math.floor((Date.now() - 8 * 86_400_000) / 1_000);
  const log = transcript([
    row("user", -8 * 86_400_000 - 10_000, { role: "user", content: "Synthetic request" }),
    row("assistant", -8 * 86_400_000 - 5_000, { role: "assistant", model: "<synthetic>", stop_reason: "stop_sequence",
      content: [{ type: "text", text: "You've hit your 5-hour limit" }] },
    { isApiErrorMessage: true, error: "rate_limit", apiError: "usage_limit_reached",
      quotaLimits: { status: "rejected", resetsAt, rateLimitType: "five_hour" } }),
  ]);
  try {
    const session = parseClaudeFile(log.file)?.session;
    assert.equal(session?.state, "idle");
    assert.equal(session?.usageLimit, undefined, "the phone must not say it is continuing after a limit from last week");
  } finally { log.done(); }
});

test("a scheduled wakeup keeps claude -p running after the turn, so the chat waits on it until it fires", () => {
  const wakeup = (offsetMs: number, id: string, input: Record<string, unknown>) =>
    row("assistant", offsetMs, { role: "assistant", stop_reason: "tool_use",
      content: [{ type: "tool_use", id, name: "ScheduleWakeup", input }] });
  const log = transcript([
    row("user", -20 * 60_000, { role: "user", content: "Synthetic request" }),
    wakeup(-19 * 60_000, "toolu_wake1", { delaySeconds: 1200, prompt: "check the agents" }),
    result(-19 * 60_000 + 500, "toolu_wake1", "Next wakeup scheduled for 15:13:00 (in 1225s). If you owe the user a status update this tick, write it now."),
    wakeup(-12 * 60_000, "toolu_wake2", { delaySeconds: 1200, prompt: "check again" }),
    result(-12 * 60_000 + 500, "toolu_wake2", "Next wakeup scheduled for 15:20:00 (in 1214s). If you owe the user a status update this tick, write it now."),
    ended(-11 * 60_000),
  ]);
  try {
    // On 30 November 2026 a phone chat's next messages waited behind such a wakeup.
    assert.equal(parseClaudeFile(log.file)?.session?.backgroundTasks, 1, "the later wakeup replaces the earlier one");
    appendFileSync(log.file, [
      row("user", -10 * 60_000, { role: "user", content: "Synthetic follow-up" }),
      wakeup(-9 * 60_000, "toolu_stop", { stop: true }),
      result(-9 * 60_000 + 500, "toolu_stop", "Loop stopped."),
      ended(-8 * 60_000),
    ].join("\n") + "\n");
    assert.equal(parseClaudeFile(log.file)?.session?.backgroundTasks, undefined, "stop leaves nothing to wait for");
  } finally { log.done(); }
});

test("a wakeup that has fired no longer holds the chat", () => {
  const log = transcript([
    row("user", -30 * 60_000, { role: "user", content: "Synthetic request" }),
    row("assistant", -29 * 60_000, { role: "assistant", stop_reason: "tool_use",
      content: [{ type: "tool_use", id: "toolu_wake", name: "ScheduleWakeup", input: { delaySeconds: 600 } }] }),
    result(-29 * 60_000 + 500, "toolu_wake", "Next wakeup scheduled for 14:50:00 (in 600s)."),
    ended(-28 * 60_000),
  ]);
  try { assert.equal(parseClaudeFile(log.file)?.session?.backgroundTasks, undefined); } finally { log.done(); }
});

test("background work is named: what it is, since when, and while the turn still runs", () => {
  const log = transcript([
    launch(-50_000, "toolu_build", "Bash", { run_in_background: true, description: "Upload the build" }),
    result(-49_000, "toolu_build", "Command running in background with ID: bbuild1. Output is being written to: /tmp/x"),
    launch(-48_000, "toolu_bare", "Bash", { run_in_background: true, command: "\n  API_TOKEN=abc123 npm   test\n" }),
    result(-47_000, "toolu_bare", "Command running in background with ID: bbare1."),
    launch(-46_000, "toolu_watch", "Monitor", { description: "errors in the log", timeout_ms: 600_000 }),
    result(-45_000, "toolu_watch", "Monitor started (task bwatch1, expires in 10m unless the source ends first)."),
    launch(-44_000, "toolu_flow", "Workflow", {}),
    result(-43_000, "toolu_flow", "Workflow launched in background. Task ID: wflow1\nSummary: Review the change\nTranscript dir: /tmp"),
    notification(-42_000, "<task-id>bwatch1</task-id>\n<summary>Monitor event</summary>\n<event>one line</event>"),
  ]);
  try {
    const working = parseClaudeFile(log.file)?.session;
    assert.equal(working?.backgroundTasks, undefined, "the turn still works");
    assert.deepEqual(working?.backgroundWork?.map(work => [work.kind, work.title]), [["command", "Upload the build"],
      ["command", "API_TOKEN=[REDACTED] npm test"], ["monitor", "errors in the log"], ["workflow", "Review the change"]]);
    assert.ok(Math.abs(working!.backgroundWork![0]!.startedAt! - (Date.now() - 49_000)) < 5_000);
    appendFileSync(log.file, launch(-41_000, "toolu_stop", "TaskStop", { task_id: "bbuild1" }) + "\n"
      + result(-40_000, "toolu_stop", '{"message":"Successfully stopped task: bbuild1","task_id":"bbuild1"}') + "\n"
      + notification(-39_000, "<task-id>bwatch1</task-id>\n<status>killed</status>") + "\n" + ended(-38_000) + "\n");
    const waiting = parseClaudeFile(log.file)?.session;
    assert.deepEqual(waiting?.backgroundWork?.map(work => work.id), ["toolu_bare", "toolu_flow"]);
    assert.equal(waiting?.backgroundTasks, 2);
  } finally { log.done(); }
});
