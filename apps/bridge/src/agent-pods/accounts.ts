import { statSync } from "node:fs";
import type { AgentAccountAgent, AgentAccountSummary, AgentPodRequest } from "../../../../packages/protocol/schema";
import { forgetAccountAuthentication } from "../agent-accounts/authentication";
import {
  AGENT_NAMES, AgentAccountRefused, accountName, addAgentAccount, agentAccount, type AgentAccount,
} from "../agent-accounts/registry";
import type { PodAccount } from "./container";
import { chooseEngine } from "./engine";
import { podStatus, removePod, setUpPod } from "./lifecycle";

const isPodAccount = (account: AgentAccount | undefined): account is PodAccount => !!account?.pod;

const isFolder = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };

/**
 * `account-add` with a pod: the account is recorded at once and its pod is set up in the background (engine,
 * container, the agent: Claude Code, Kimi Code or Antigravity); the snapshot follows its phase. No GrantTap hooks
 * or MCP server go into its folder: they would point at this computer's runtime, which the pod cannot see.
 */
export function addPodAccount(label: string, request: AgentPodRequest, agent: AgentAccountAgent = "claude"): string {
  const folders = [...new Set(request.folders)];
  const missing = folders.find(folder => !isFolder(folder));
  if (missing) throw new AgentAccountRefused(`${missing} is not a folder on this computer.`);
  let engine;
  try { engine = chooseEngine(request.engine); } catch (error) { throw new AgentAccountRefused((error as Error).message); }
  const { account } = addAgentAccount(label, Date.now(), { engine, folders }, agent);
  forgetAccountAuthentication(account.id);
  if (isPodAccount(account)) void setUpPod(account);
  return `Added ${accountName(account)} in a ${engine === "podman" ? "Podman" : "Docker"} pod. `
    + "It is being set up now; sign in when it is ready.";
}

/** `account-pod-retry`: sets a pod up again after a failure, or after its container was removed. */
export function retryPod(id: string, agent: AgentAccountAgent = "claude"): string {
  const account = agentAccount(id);
  if (!account) throw new AgentAccountRefused(`This ${AGENT_NAMES[agent]} account was already removed.`);
  if (!isPodAccount(account)) throw new AgentAccountRefused(`${accountName(account)} does not run in a pod.`);
  void setUpPod(account);
  return `Setting up the pod for ${accountName(account)} again.`;
}

/** The pod fields of an account's summary and state; none for an account without a pod. */
export const withPod = {
  status: (account: AgentAccount): Pick<AgentAccountSummary, "pod"> => isPodAccount(account) ? { pod: podStatus(account) } : {},
  remove: (account: AgentAccount): void => { if (isPodAccount(account)) void removePod(account); },
};
