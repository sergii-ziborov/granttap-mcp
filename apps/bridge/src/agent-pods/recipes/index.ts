/** What each agent needs in its pod: installer, executable, data folder, environment and sign-in check; see README.md. */
import type { AgentAccountAgent, AgentAccountAuthentication } from "../../../../../packages/protocol/schema";
import { AGENT_NAMES } from "../../agent-accounts/registry";
import { kimiAuthentication } from "../../providers/kimi/account";
import { INSTALLERS } from "../../tools/installer";
import type { EngineResult } from "../engine";
export { podAccountForChat, type ChatPodAccount } from "./chats";

/**
 * How a pod's sign-in is read: a status command run in the pod and its answer, or, for an agent that keeps its
 * sign-in in a file of the account's folder, that folder read on this computer without starting the pod.
 */
export type PodSignInCheck =
  | { inPod: string[]; read: (result: EngineResult) => AgentAccountAuthentication }
  | { onComputer: (folder: string) => AgentAccountAuthentication };

export type PodRecipe = {
  agent: AgentAccountAgent;
  name: string;
  /** Where the agent's own Linux installer puts it for the container's root user. */
  binary: string;
  installer: { script: string; shell: "bash" | "sh" };
  /** Where the account's folder on this computer is mounted in the container. */
  mountedAt: (folder: string) => string;
  /** Set on the container and on every process in it: paths GrantTap chose, never a secret. */
  env: (folder: string) => string[];
  /** The computer's settings for the agent passed into each run by name, never by value. */
  passed?: RegExp;
  /** A run's arguments as the pod runs them. */
  runArgs: (args: string[]) => string[];
  signIn: PodSignInCheck;
};

/**
 * In a pod nobody can approve a tool action live, and the container is the boundary the person chose: Claude
 * Code runs with its permission prompts off there, whatever mode the chat asked for.
 */
export function podClaudeArgs(args: string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--permission-mode") { index += 1; continue; }
    kept.push(args[index]!);
  }
  return ["--permission-mode", "bypassPermissions", ...kept];
}

const sameArgs = (args: string[]): string[] => args;
const atItsOwnPath = (folder: string): string => folder;
const installer = (agent: AgentAccountAgent) => ({ script: INSTALLERS[agent].script, shell: INSTALLERS[agent].shell });

const RECIPES: Record<AgentAccountAgent, PodRecipe> = {
  claude: {
    agent: "claude", name: AGENT_NAMES.claude, binary: "/root/.local/bin/claude", installer: installer("claude"),
    mountedAt: atItsOwnPath, env: folder => [`CLAUDE_CONFIG_DIR=${folder}`, "IS_SANDBOX=1"],
    passed: /^CLAUDE_CODE_[A-Z0-9_]{1,80}$/, runArgs: podClaudeArgs,
    signIn: { inPod: ["auth", "status", "--json"], read: result => {
      const value = JSON.parse(result.stdout) as { loggedIn?: unknown };
      return typeof value.loggedIn === "boolean" ? (value.loggedIn ? "signed-in" : "signed-out") : "unknown";
    } },
  },
  // Kimi Code's installer puts it in `~/.kimi-code/bin` and its data in `KIMI_CODE_HOME` (checked 2026-12-21).
  kimi: {
    agent: "kimi", name: AGENT_NAMES.kimi, binary: "/root/.kimi-code/bin/kimi", installer: installer("kimi"),
    mountedAt: atItsOwnPath, env: folder => [`KIMI_CODE_HOME=${folder}`], runArgs: sameArgs,
    // Its token file is in the folder mounted at the same path: read here, as for the computer's own Kimi Code.
    signIn: { onComputer: folder => kimiAuthentication({ KIMI_CODE_HOME: folder }) },
  },
  // agy's installer puts it in `~/.local/bin`; agy keeps its sign-in, settings and conversations in `~/.gemini`,
  // with no setting to move it (checked 2026-12-21). The account's folder is mounted there.
  antigravity: {
    agent: "antigravity", name: AGENT_NAMES.antigravity, binary: "/root/.local/bin/agy", installer: installer("antigravity"),
    mountedAt: () => "/root/.gemini", env: () => [], runArgs: sameArgs,
    // `agy login --status` exits 0 when signed in and 1 when not; anything else is its own failure.
    signIn: { inPod: ["login", "--status"], read: result => result.code === 0 ? "signed-in"
      : result.code === 1 ? "signed-out" : "unknown" },
  },
};

/** The agents a pod can run: each has a recipe here. */
export const POD_AGENTS = Object.keys(RECIPES) as AgentAccountAgent[];

export const podRecipe = (agent: AgentAccountAgent): PodRecipe => RECIPES[agent];
