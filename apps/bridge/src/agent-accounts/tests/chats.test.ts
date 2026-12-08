import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { addAgentAccount } from "../registry";
import {
  accountOfTranscript, claudeAccountEnvironment, claudeAccountOfSession, claudeTranscriptRoots, rememberChatAccount,
  releaseInheritedAccountFolder,
} from "../chats";
import { claudeLogPath } from "../../sessions/scan/claude/shared";
import { restoreNativeTranscriptSource } from "../../sessions/native-source";
import { scanSessions, scanSessionHistory } from "../../sessions";
import { providerProcessEnvironment } from "../../reply/process";
import { accountSandbox, writeTranscript } from "./support";

const WORK_CHAT = "a0000000-0000-4000-8000-00000000000a";
const DEFAULT_CHAT = "d0000000-0000-4000-8000-00000000000d";

test("a transcript is looked up by its chat id in the default folder and in every account's", (t) => {
  const { home, projects } = accountSandbox(t);
  const { account } = addAgentAccount("Work");
  const workFile = join(home, ".claude-work", "projects", "-Users-me-client", `${WORK_CHAT}.jsonl`);
  writeTranscript(workFile, WORK_CHAT);
  writeTranscript(join(projects, "-Users-me-app", `${DEFAULT_CHAT}.jsonl`), DEFAULT_CHAT);
  assert.deepEqual(claudeTranscriptRoots(), [{ root: projects },
    { root: join(home, ".claude-work", "projects"), account }]);
  assert.equal(claudeLogPath(WORK_CHAT), workFile, "found before any catalog scan indexed it");
  assert.equal(accountOfTranscript(workFile)?.id, "work");
  assert.equal(accountOfTranscript(join(projects, "-Users-me-app", `${DEFAULT_CHAT}.jsonl`)), undefined);
  assert.equal(claudeAccountOfSession(WORK_CHAT)?.id, "work");
  assert.equal(claudeAccountOfSession(DEFAULT_CHAT), undefined, "a default-account chat has no account");
  assert.equal(claudeAccountOfSession("../escape"), undefined);
  assert.equal(restoreNativeTranscriptSource({ agent: "claude", sessionId: WORK_CHAT }, workFile), true,
    "a saved source inside an account's folder is trusted again after a restart");
  const fresh = "f0000000-0000-4000-8000-00000000000f";
  assert.equal(claudeAccountOfSession(fresh), undefined);
  rememberChatAccount(fresh, account);
  assert.equal(claudeAccountOfSession(fresh)?.id, "work", "a new chat is known before its transcript is written");
});

test("the catalog tags chats found in an account's folder with that account", (t) => {
  const { home, projects } = accountSandbox(t);
  writeTranscript(join(projects, "-Users-me-app", `${DEFAULT_CHAT}.jsonl`), DEFAULT_CHAT);
  const before = scanSessions().sessions.find((session) => session.sessionId === DEFAULT_CHAT)!;
  assert.equal("account" in before, false);
  addAgentAccount("Client X");
  writeTranscript(join(home, ".claude-client-x", "projects", "-Users-me-client", `${WORK_CHAT}.jsonl`), WORK_CHAT);
  const old = "0ld00000-0000-4000-8000-000000000001";
  writeTranscript(join(home, ".claude-client-x", "projects", "-Users-me-client", `${old}.jsonl`), old,
    Date.now() - 3 * 86_400_000);
  const live = scanSessions().sessions;
  const work = live.find((session) => session.sessionId === WORK_CHAT)!;
  assert.equal(work.account, "client-x");
  assert.equal(work.accountLabel, "Client X");
  const chat = live.find((session) => session.sessionId === DEFAULT_CHAT)!;
  assert.equal(chat.account, undefined);
  assert.equal(chat.accountLabel, undefined);
  assert.equal(JSON.stringify(chat), JSON.stringify(before), "a default-account chat is published exactly as before");
  const history = scanSessionHistory().find((session) => session.sessionId === old);
  assert.equal(history?.account, "client-x", "history rows carry the account too");
});

test("CLAUDE_CONFIG_DIR is set for an account's run and never for the default account's", (t) => {
  const { home } = accountSandbox(t);
  const { account } = addAgentAccount("Work");
  const env = { PATH: "/bin" };
  assert.equal(claudeAccountEnvironment(env, undefined), env, "the default environment is handed on as it is");
  assert.deepEqual(claudeAccountEnvironment(env, account), { PATH: "/bin", CLAUDE_CONFIG_DIR: join(home, ".claude-work") });
  assert.equal(providerProcessEnvironment(undefined).CLAUDE_CONFIG_DIR, undefined);
  assert.equal(providerProcessEnvironment(undefined, account).CLAUDE_CONFIG_DIR, join(home, ".claude-work"));
});

test("an account's folder inherited by GrantTap never runs a default-account chat", (t) => {
  const { home } = accountSandbox(t);
  const { account } = addAgentAccount("Work");
  const inherited = { PATH: "/bin", CLAUDE_CONFIG_DIR: join(home, ".claude-work") };
  assert.equal(claudeAccountEnvironment(inherited, undefined).CLAUDE_CONFIG_DIR, undefined,
    "a default chat started by a process that came from the Work chat runs in the default folder");
  assert.equal(claudeAccountEnvironment(inherited, account).CLAUDE_CONFIG_DIR, join(home, ".claude-work"));
  const custom = { CLAUDE_CONFIG_DIR: join(home, "my-claude") };
  assert.equal(claudeAccountEnvironment(custom, undefined).CLAUDE_CONFIG_DIR, join(home, "my-claude"),
    "a default folder the person chose stays");
  const env: NodeJS.ProcessEnv = { CLAUDE_CONFIG_DIR: join(home, ".claude-work", ".") };
  assert.equal(releaseInheritedAccountFolder(env)?.id, "work");
  assert.equal(env.CLAUDE_CONFIG_DIR, undefined, "the monitor drops it at start");
  assert.equal(releaseInheritedAccountFolder(custom), undefined);
  assert.equal(custom.CLAUDE_CONFIG_DIR, join(home, "my-claude"));
});
