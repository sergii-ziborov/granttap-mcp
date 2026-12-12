import { statSync } from "node:fs";
import type { AgentAccountSummary, AgentPodRequest } from "../../../../packages/protocol/schema";
import { forgetAccountAuthentication } from "../agent-accounts/authentication";
import { AgentAccountRefused, addAgentAccount, agentAccount, type AgentAccount } from "../agent-accounts/registry";
import type { PodAccount } from "./container";
import { chooseEngine } from "./engine";
import { podStatus, removePod, setUpPod } from "./lifecycle";

const isPodAccount = (account: AgentAccount | undefined): account is PodAccount => !!account?.pod;

const isFolder = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };

/**
 * `account-add` with a pod: the account is recorded at once and its pod is set up in the background (engine,
 * container, Claude Code); the snapshot follows its phase. No GrantTap hooks or MCP server go into its folder:
 * they would point at this computer's runtime, which the pod cannot see.
 */
export function addPodAccount(label: string, request: AgentPodRequest): string {
  const folders = [...new Set(request.folders)];
  const missing = folders.find(folder => !isFolder(folder));
  if (missing) throw new AgentAccountRefused(`${missing} is not a folder on this computer.`);
  let engine;
  try { engine = chooseEngine(request.engine); } catch (error) { throw new AgentAccountRefused((error as Error).message); }
  const { account } = addAgentAccount(label, Date.now(), { engine, folders });
  forgetAccountAuthentication(account.id);
  if (isPodAccount(account)) void setUpPod(account);
  return `Added Claude Code · ${account.label} in a ${engine === "podman" ? "Podman" : "Docker"} pod. `
    + "It is being set up now; sign in when it is ready.";
}

/** `account-pod-retry`: sets a pod up again after a failure, or after its container was removed. */
export function retryPod(id: string): string {
  const account = agentAccount(id);
  if (!account) throw new AgentAccountRefused("This Claude Code account was already removed.");
  if (!isPodAccount(account)) throw new AgentAccountRefused(`Claude Code · ${account.label} does not run in a pod.`);
  void setUpPod(account);
  return `Setting up the pod for Claude Code · ${account.label} again.`;
}

/** The pod fields of an account's summary and state; none for an account without a pod. */
export const withPod = {
  status: (account: AgentAccount): Pick<AgentAccountSummary, "pod"> => isPodAccount(account) ? { pod: podStatus(account) } : {},
  remove: (account: AgentAccount): void => { if (isPodAccount(account)) void removePod(account); },
};
