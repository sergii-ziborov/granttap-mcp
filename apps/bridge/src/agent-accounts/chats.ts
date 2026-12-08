import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { claudeProjectsRoot } from "../sessions/support/common";
import { accountFolder, agentAccount, listAgentAccounts, type AgentAccount } from "./registry";

/** Where Claude Code keeps transcripts: the default root, then each account's `<folder>/projects`. */
export type ClaudeTranscriptRoot = { root: string; account?: AgentAccount };

export function claudeTranscriptRoots(): ClaudeTranscriptRoot[] {
  return [{ root: claudeProjectsRoot() },
    ...listAgentAccounts().map((account) => ({ root: join(accountFolder(account.id), "projects"), account }))];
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
  const accounts = listAgentAccounts();
  if (!accounts.length || !SESSION_ID.test(sessionId)) return undefined;
  const remembered = agentAccount(startedIn.get(sessionId));
  if (remembered) return remembered;
  const file = `${sessionId}.jsonl`;
  return accounts.find((account) => {
    const projects = join(accountFolder(account.id), "projects");
    let folders: string[];
    try { folders = readdirSync(projects); } catch { return false; }
    return folders.some((folder) => existsSync(join(projects, folder, file)));
  });
}

/**
 * The environment a Claude Code process runs with for `account`: Claude Code reads that account's folder
 * through `CLAUDE_CONFIG_DIR`. Without an account the environment is returned as it is.
 */
export function claudeAccountEnvironment(env: NodeJS.ProcessEnv, account: AgentAccount | undefined): NodeJS.ProcessEnv {
  return account ? { ...env, CLAUDE_CONFIG_DIR: accountFolder(account.id) } : env;
}
