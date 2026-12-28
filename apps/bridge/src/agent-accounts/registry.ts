import { mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  AgentAccountAgent, AgentAccountId, AgentAccountLabel, AgentPodEngine, AgentPodFolder, MAX_AGENT_ACCOUNTS, MAX_POD_FOLDERS,
} from "../../../../packages/protocol/schema";
import { configDir } from "../config/runtime/paths";
import { writePrivateFile } from "../config/access/write-private";

/** An account's pod: the engine its container runs on and the project folders it sees (`../agent-pods`). */
export type AccountPod = { engine: AgentPodEngine; folders: string[] };
/**
 * An extra agent sign-in, kept in its own folder (`accountFolder`); with `pod`, run in a container. Claude Code
 * accounts may run on the computer or in a pod; Kimi Code and Google Antigravity ones only in a pod.
 */
export type AgentAccount = { id: string; agent: AgentAccountAgent; label: string; createdAt: number; pod?: AccountPod };

/** What the phone and messages call each agent. */
export const AGENT_NAMES: Record<AgentAccountAgent, string> = {
  claude: "Claude Code", kimi: "Kimi Code", antigravity: "Google Antigravity",
};
/** "Claude Code · Work", "Kimi Code · Home": how the phone and every message name an account. */
export const accountName = (account: Pick<AgentAccount, "agent" | "label">): string =>
  `${AGENT_NAMES[account.agent]} · ${account.label}`;
/** The account's folder is the agent's own folder name with `-<id>`: Claude Code's, Kimi Code's, agy's `.gemini`. */
const FOLDER_NAMES: Record<AgentAccountAgent, string> = { claude: ".claude", kimi: ".kimi-code", antigravity: ".gemini" };

export class AgentAccountRefused extends Error {}

export const registryPath = (): string => join(configDir(), "agent-accounts.json");

/**
 * `~/.claude-<id>` (on Windows `%USERPROFILE%\.claude-<id>`): Claude Code runs there with `CLAUDE_CONFIG_DIR`.
 * A Kimi Code pod keeps `~/.kimi-code-<id>` (`KIMI_CODE_HOME`), an Antigravity pod `~/.gemini-<id>`.
 */
export function accountFolder(id: string, agent: AgentAccountAgent = "claude"): string {
  return join(homedir(), `${FOLDER_NAMES[agent]}-${id}`);
}

/** The folder as the person would type it, for messages. */
export function displayFolder(id: string, agent: AgentAccountAgent = "claude"): string {
  return process.platform === "win32" ? `%USERPROFILE%\\${FOLDER_NAMES[agent]}-${id}` : `~/${FOLDER_NAMES[agent]}-${id}`;
}

let cached: { path: string; stamp: string; accounts: AgentAccount[] } | undefined;

function readable(value: unknown): AgentAccount | undefined {
  const row = value as Partial<AgentAccount> | null;
  const agent = AgentAccountAgent.safeParse(row?.agent);
  if (!row || typeof row !== "object" || !agent.success) return undefined;
  const id = AgentAccountId.safeParse(row.id), label = AgentAccountLabel.safeParse(row.label);
  if (!id.success || !label.success || typeof row.createdAt !== "number" || !Number.isFinite(row.createdAt)) return undefined;
  const pod = readablePod(row.pod);
  // Only Claude Code runs on the computer itself in an account; the others exist only as a pod.
  if (agent.data !== "claude" && !pod) return undefined;
  return { id: id.data, agent: agent.data, label: label.data, createdAt: row.createdAt, ...(pod ? { pod } : {}) };
}

function readablePod(value: unknown): AccountPod | undefined {
  const pod = value as Partial<AccountPod> | null | undefined;
  const engine = AgentPodEngine.safeParse(pod?.engine);
  if (!engine.success || !Array.isArray(pod?.folders)) return undefined;
  const folders = pod.folders.filter(folder => AgentPodFolder.safeParse(folder).success).slice(0, MAX_POD_FOLDERS);
  return folders.length ? { engine: engine.data, folders } : undefined;
}

/** The accounts on this computer, oldest first. A missing or unreadable registry has none. */
export function listAgentAccounts(): AgentAccount[] {
  const path = registryPath();
  let stamp: string;
  try {
    const stat = statSync(path);
    stamp = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
  } catch { return []; }
  if (cached?.path === path && cached.stamp === stamp) return cached.accounts;
  let accounts: AgentAccount[] = [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown; accounts?: unknown };
    const seen = new Set<string>();
    if (parsed?.version === 1 && Array.isArray(parsed.accounts)) {
      for (const row of parsed.accounts) {
        const account = readable(row);
        if (!account || seen.has(account.id) || accounts.length >= MAX_AGENT_ACCOUNTS) continue;
        seen.add(account.id);
        accounts.push(account);
      }
    }
  } catch { accounts = []; }
  cached = { path, stamp, accounts };
  return accounts;
}

export function agentAccount(id: string | undefined): AgentAccount | undefined {
  return id ? listAgentAccounts().find((account) => account.id === id) : undefined;
}

function save(accounts: AgentAccount[]): void {
  writePrivateFile(registryPath(), JSON.stringify({ version: 1, accounts }, null, 2) + "\n");
  cached = undefined;
}

/**
 * The id a new account takes: its label as a lowercase ASCII slug (`Work` → `work`, `Café` → `cafe`), or
 * `account` for a label with no Latin letters or digits ("Работа"), made unique with `-2`, `-3`…
 */
export function accountSlug(label: string, taken: ReadonlySet<string>): string {
  const base = label.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 26).replace(/-+$/, "") || "account";
  if (!taken.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const candidate = `${base}-${index}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Records a new account and makes its folder; a folder kept from an earlier account of that id is used again.
 * A Kimi Code or Antigravity account needs its pod: it never runs on the computer itself.
 */
export function addAgentAccount(label: string, now = Date.now(), pod?: AccountPod, agent: AgentAccountAgent = "claude"):
  { account: AgentAccount; folderExisted: boolean } {
  if (agent !== "claude" && !pod) {
    throw new AgentAccountRefused(`${AGENT_NAMES[agent]} accounts run in a pod. Add one as an agent in a pod.`);
  }
  const parsed = AgentAccountLabel.safeParse(label);
  if (!parsed.success) throw new AgentAccountRefused("Name the account with 1 to 40 characters.");
  const accounts = listAgentAccounts();
  if (accounts.length >= MAX_AGENT_ACCOUNTS) {
    // The limit counts every agent's accounts; a computer with Claude Code accounts only reads as before.
    const only = accounts.every((item) => item.agent === accounts[0]!.agent) ? `${AGENT_NAMES[accounts[0]!.agent]} ` : "";
    throw new AgentAccountRefused(`This computer already has ${MAX_AGENT_ACCOUNTS} ${only}accounts. Remove one first.`);
  }
  const account: AgentAccount = { id: accountSlug(parsed.data, new Set(accounts.map((item) => item.id))),
    agent, label: parsed.data, createdAt: now, ...(pod ? { pod } : {}) };
  const folder = accountFolder(account.id, agent);
  let folderExisted = true;
  try { statSync(folder); } catch { folderExisted = false; }
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  save([...accounts, account]);
  return { account, folderExisted };
}

/** Drops the account from the registry. Its folder, with the person's chats and sign-in, is never deleted. */
export function removeAgentAccount(id: string): AgentAccount | undefined {
  const accounts = listAgentAccounts();
  const removed = accounts.find((account) => account.id === id);
  if (removed) save(accounts.filter((account) => account !== removed));
  return removed;
}
