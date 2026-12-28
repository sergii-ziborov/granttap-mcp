import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { claudeProjectsRoot } from "../sessions/support/common";
import { accountFolder, agentAccount, listAgentAccounts, type AgentAccount } from "./registry";

/** Where Claude Code keeps transcripts: the default root, then each account's `<folder>/projects`. */
export type ClaudeTranscriptRoot = { root: string; account?: AgentAccount };

/** The Claude Code accounts; a Kimi Code or Antigravity pod keeps no Claude transcripts or config. */
const claudeAccounts = (): AgentAccount[] => listAgentAccounts().filter((account) => account.agent === "claude");

export function claudeTranscriptRoots(): ClaudeTranscriptRoot[] {
  return [{ root: claudeProjectsRoot() },
    ...claudeAccounts().map((account) => ({ root: join(accountFolder(account.id), "projects"), account }))];
}

/** The account whose folder holds this transcript path, or none for the default root. */
export function accountOfTranscript(path: string, roots = claudeTranscriptRoots()): AgentAccount | undefined {
  return roots.find(({ root, account }) => {
    if (!account) return false;
    const inside = relative(root, path);
    return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
  })?.account;
}

/** New chats started in an account, by the id given before their transcript exists. */
const startedIn = new Map<string, string>();
const MAX_STARTED = 512;

export function rememberChatAccount(sessionId: string, account: AgentAccount | undefined): void {
  if (!account) return;
  if (startedIn.size >= MAX_STARTED) startedIn.delete(startedIn.keys().next().value!);
  startedIn.set(sessionId, account.id);
}

const SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * The account a Claude chat belongs to: the one it was started in here, else the one whose folder holds
 * its transcript (`<folder>/projects/<project>/<sessionId>.jsonl`). A chat of the default account has none.
 * The one place that decides it; every run of the chat uses `claudeAccountEnvironment` with the answer.
 */
export function claudeAccountOfSession(sessionId: string): AgentAccount | undefined {
  const accounts = claudeAccounts();
  if (!accounts.length || !SESSION_ID.test(sessionId)) return undefined;
  const remembered = agentAccount(startedIn.get(sessionId));
  if (remembered?.agent === "claude") return remembered;
  const file = `${sessionId}.jsonl`;
  return accounts.find((account) => {
    const projects = join(accountFolder(account.id), "projects");
    let folders: string[];
    try { folders = readdirSync(projects); } catch { return false; }
    return folders.some((folder) => existsSync(join(projects, folder, file)));
  });
}

/** The account whose folder `folder` is, by resolved path; none for any other folder. */
export function accountOfFolder(folder: string | undefined): AgentAccount | undefined {
  if (!folder) return undefined;
  const target = resolve(folder);
  return claudeAccounts().find((account) => resolve(accountFolder(account.id)) === target);
}

/**
 * The environment a Claude Code process runs with for `account`: Claude Code reads that account's folder
 * through `CLAUDE_CONFIG_DIR`. A default-account run never keeps an account's folder that GrantTap itself
 * inherited (it was started from that account's chat or terminal); any other folder the person set stays.
 * Another agent's account (a Kimi Code or Antigravity pod) has no Claude Code folder and reads as none here.
 */
export function claudeAccountEnvironment(env: NodeJS.ProcessEnv, account: AgentAccount | undefined): NodeJS.ProcessEnv {
  if (account?.agent === "claude") return { ...env, CLAUDE_CONFIG_DIR: accountFolder(account.id) };
  if (!accountOfFolder(env.CLAUDE_CONFIG_DIR)) return env;
  const { CLAUDE_CONFIG_DIR: _inherited, ...rest } = env;
  return rest;
}

/**
 * The monitor speaks for the default account: started from an account's chat or terminal it would read
 * that account's sessions, usage and models as the default's. It drops such an inherited folder at start.
 */
export function releaseInheritedAccountFolder(env: NodeJS.ProcessEnv = process.env): AgentAccount | undefined {
  const inherited = accountOfFolder(env.CLAUDE_CONFIG_DIR);
  if (inherited) delete env.CLAUDE_CONFIG_DIR;
  return inherited;
}
