import type {
  AgentAccountState, AgentAccountSummary, DeviceManagementRequest,
} from "../../../../packages/protocol/schema";
import { ACCOUNT_ACTIONS } from "../../../../packages/protocol/schema";
import { accountAuthentication, cachedAccountAuthentication, forgetAccountAuthentication } from "./authentication";
import {
  accountFolder, AgentAccountRefused, addAgentAccount, agentAccount, displayFolder, listAgentAccounts,
  removeAgentAccount, type AgentAccount,
} from "./registry";
import { installAccountIntegrations } from "./setup";
import { addPodAccount, retryPod, withPod } from "../agent-pods/accounts";

type AccountAction = (typeof ACCOUNT_ACTIONS)[number];

/** What the computer is doing for an account now: GrantTap's own runs of it, and an open sign-in. */
export type AccountActivity = { activeRuns: (id: string) => number; signingIn: (id: string) => boolean };

export function isAccountAction(action: string): action is AccountAction {
  return (ACCOUNT_ACTIONS as readonly string[]).includes(action);
}

export const accountName = (account: Pick<AgentAccount, "label">): string => `Claude Code · ${account.label}`;

function addAccount(label: string): string {
  const { account } = addAgentAccount(label);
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

function removeAccount(id: string, activity: AccountActivity): string {
  const account = agentAccount(id);
  if (!account) return "This Claude Code account was already removed.";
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
  return `Removed ${accountName(account)} from GrantTap. ${pod}Its folder ${displayFolder(id)} stays on this computer, `
    + "with its chats and sign-in.";
}

/** Carries out `account-add` or `account-remove` and says what happened; a refusal throws its reason. */
export function changeAgentAccount(request: DeviceManagementRequest, activity: AccountActivity): string {
  if (request.agent !== "claude") throw new AgentAccountRefused("Accounts are for Claude Code.");
  if (request.action === "account-add") {
    return request.accountPod ? addPodAccount(request.accountLabel ?? "", request.accountPod) : addAccount(request.accountLabel ?? "");
  }
  if (request.action === "account-pod-retry") return retryPod(request.account ?? "");
  if (request.action === "account-remove") return removeAccount(request.account ?? "", activity);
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
