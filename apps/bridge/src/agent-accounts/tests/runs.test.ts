import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { SessionInfo } from "../../../../../packages/protocol/schema";
import { addAgentAccount } from "../registry";
import { createClaudeSession, deliverToSession } from "../../reply";
import { compactClaudeSession } from "../../context-compaction/claude";
import { providerSignIns } from "../../reply/process/auth-failure";
import { accountSandbox, fakeClaude, useEnvironment, writeTranscript } from "./support";

const WORK_CHAT = "a1000000-0000-4000-8000-00000000000a";
const DEFAULT_CHAT = "d1000000-0000-4000-8000-00000000000d";
const chat = (sessionId: string, cwd: string): SessionInfo => ({ sessionId, agent: "claude", cwd, state: "idle",
  startedAt: 1, lastActivityAt: 1, tokensSession: 0, tokensLastTurn: 0 });

/** Every Claude Code process GrantTap starts for a chat of an account runs in that account's folder. */
test("Claude runs for an account's chats carry its folder; the default account's carry none", async (t) => {
  const { home, projects, config } = accountSandbox(t);
  const claude = fakeClaude(config);
  useEnvironment(t, { GRANTTAP_CLAUDE_BIN: claude.bin, GRANTTAP_RUN_SURVIVAL: "0" });
  const { account } = addAgentAccount("Work");
  const folder = join(home, ".claude-work");
  const cwd = join(config, "project");
  mkdirSync(cwd, { recursive: true });
  writeTranscript(join(folder, "projects", "-project", `${WORK_CHAT}.jsonl`), WORK_CHAT);
  writeTranscript(join(projects, "-project", `${DEFAULT_CHAT}.jsonl`), DEFAULT_CHAT);
  const runs = () => readFileSync(claude.calls, "utf8").split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as { args: string[]; configDir: string | null });

  const started: string[] = [];
  const created = await createClaudeSession("Start", cwd, 10_000, [], undefined, "op-work", undefined,
    (id) => started.push(id), undefined, account);
  assert.equal(created.ok, true);
  await createClaudeSession("Start", cwd, 10_000, [], undefined, "op-default");
  assert.equal((await deliverToSession(chat(WORK_CHAT, cwd), "Go on", 10_000)).ok, true);
  assert.equal((await deliverToSession(chat(DEFAULT_CHAT, cwd), "Go on", 10_000)).ok, true);
  assert.equal((await deliverToSession(chat(started[0]!, cwd), "Next", 10_000)).ok, true,
    "the chat New Task started in the account, before its transcript is read");
  await compactClaudeSession(chat(WORK_CHAT, cwd), 10_000);
  await compactClaudeSession(chat(DEFAULT_CHAT, cwd), 10_000);

  assert.deepEqual(runs().map(({ args, configDir }) => [args.includes("--resume") ? args[args.indexOf("--resume") + 1]
    : "new", args.at(-1), configDir]), [
    ["new", "Start", folder],
    ["new", "Start", null],
    [WORK_CHAT, "Go on", folder],
    [DEFAULT_CHAT, "Go on", null],
    [started[0], "Next", folder],
    [WORK_CHAT, "/compact", folder],
    [DEFAULT_CHAT, "/compact", null],
  ]);
});

test("an account's refused sign-in names the account and leaves the default Claude Code signed in", async (t) => {
  const { home, config } = accountSandbox(t);
  const bin = join(config, "claude-signed-out.cjs");
  writeFileSync(bin, `#!${process.execPath}\nprocess.stderr.write("Not logged in · Please run /login\\n"); process.exit(1);\n`);
  chmodSync(bin, 0o755);
  useEnvironment(t, { GRANTTAP_CLAUDE_BIN: bin, GRANTTAP_RUN_SURVIVAL: "0" });
  addAgentAccount("Work");
  writeTranscript(join(home, ".claude-work", "projects", "-project", `${WORK_CHAT}.jsonl`), WORK_CHAT);
  providerSignIns.accepted("claude");
  const result = await deliverToSession(chat(WORK_CHAT, config), "Go on", 10_000);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /^Sign-in required for Claude Code · Work\./);
  assert.equal(providerSignIns.wasRefused("claude"), false, "the default account's sign-in is not marked refused");
});
