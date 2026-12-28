import type {
  AgentAccountState, AgentAccountSummary, DeviceManagementRequest,
} from "../../../../packages/protocol/schema";
import { ACCOUNT_ACTIONS, AgentAccountAgent } from "../../../../packages/protocol/schema";
import { accountAuthentication, cachedAccountAuthentication, forgetAccountAuthentication } from "./authentication";
import {
  AGENT_NAMES, accountFolder, accountName, AgentAccountRefused, addAgentAccount, agentAccount, displayFolder,
  listAgentAccounts, removeAgentAccount,
} from "./registry";
import { installAccountIntegrations } from "./setup";
import { addPodAccount, retryPod, withPod } from "../agent-pods/accounts";

type AccountAction = (typeof ACCOUNT_ACTIONS)[number];

/** What the computer is doing for an account now: GrantTap's own runs of it, and an open sign-in. */
export type AccountActivity = { activeRuns: (id: string) => number; signingIn: (id: string) => boolean };

export function isAccountAction(action: string): action is AccountAction {
  return (ACCOUNT_ACTIONS as readonly string[]).includes(action);
}

export { accountName };

/** An account on the computer itself: Claude Code only, with GrantTap's hooks and MCP server in its folder. */
function addAccount(label: string, agent: AgentAccountAgent): string {
  const { account } = addAgentAccount(label, Date.now(), undefined, agent);
  forgetAccountAuthentication(account.id);
  let problems: string[];
  try {
    const { hooks, mcp } = installAccountIntegrations(accountFolder(account.id));
    problems = [hooks, mcp].filter((result) => result.status === "manual").map((result) => result.detail);
  } catch (error) { problems = [error instanceof Error ? error.message : String(error)]; }
  return problems.length
    ? `Added ${accountName(account)}, but GrantTap could not finish its setup: ${problems.join(" ")}`.slice(0, 512)
    : `Added ${accountName(account)}. Sign in to use it.`;
}

function removeAccount(id: string, activity: AccountActivity, agent: AgentAccountAgent): string {
  const account = agentAccount(id);
  if (!account) return `This ${AGENT_NAMES[agent]} account was already removed.`;
  if (activity.activeRuns(id) > 0) {
    throw new AgentAccountRefused(`${accountName(account)} is running a task. Wait for it to finish, then remove the account.`);
  }
  if (activity.signingIn(id)) {
    throw new AgentAccountRefused(`Finish or cancel signing in to ${accountName(account)} first.`);
  }
  removeAgentAccount(id);
  forgetAccountAuthentication(id);
  const pod = account.pod ? "Its pod's container is removed. " : "";
  if (account.pod) withPod.remove(account);
  return `Removed ${accountName(account)} from GrantTap. ${pod}Its folder ${displayFolder(id, account.agent)} stays on this computer, `
    + "with its chats and sign-in.";
}

/**
 * Carries out `account-add`, `account-remove` or `account-pod-retry` and says what happened; a refusal throws its
 * reason. `agent` names the new account's agent; a Kimi Code or Antigravity account must come with its pod.
 * Removal and retry act on the account by its id, whatever agent the phone named.
 */
export function changeAgentAccount(request: DeviceManagementRequest, activity: AccountActivity): string {
  const agent = AgentAccountAgent.safeParse(request.agent);
  if (!agent.success) throw new AgentAccountRefused("Accounts are for Claude Code, Kimi Code and Google Antigravity.");
  if (request.action === "account-add") {
    return request.accountPod ? addPodAccount(request.accountLabel ?? "", request.accountPod, agent.data)
      : addAccount(request.accountLabel ?? "", agent.data);
  }
  if (request.action === "account-pod-retry") return retryPod(request.account ?? "", agent.data);
  if (request.action === "account-remove") return removeAccount(request.account ?? "", activity, agent.data);
  throw new AgentAccountRefused("This is not an account action.");
}

/** The accounts in the management snapshot, with their sign-in read again when it is older than a minute. */
export function agentAccountStates(activity: Pick<AccountActivity, "activeRuns">): Promise<AgentAccountState[]> {
  return Promise.all(listAgentAccounts().map(async (account) => ({
    id: account.id, agent: account.agent, label: account.label,
    authentication: await accountAuthentication(account),
    activeRequests: activity.activeRuns(account.id), createdAt: account.createdAt, ...withPod.status(account),
  })));
}

/** `agentAccounts` for `sessions.status`: always present, possibly empty, and never waiting on Claude Code. */
export function agentAccountsCatalogStatus(): { agentAccounts: AgentAccountSummary[] } {
  return { agentAccounts: listAgentAccounts().map((account) => ({
    id: account.id, agent: account.agent, label: account.label, authentication: cachedAccountAuthentication(account),
    ...withPod.status(account),
  })) };
}
