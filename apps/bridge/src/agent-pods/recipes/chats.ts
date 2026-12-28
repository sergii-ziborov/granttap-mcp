import type { SessionInfo } from "../../../../../packages/protocol/schema";
import { AGENT_NAMES, agentAccount, type AgentAccount } from "../../agent-accounts/registry";
import { recordedConversationSession } from "../../sessions/recorded-conversations";
import type { PodAccount } from "../container";

/** Agents whose visible history GrantTap records itself, and whose accounts exist only as pods. */
type RecordedAgent = "kimi" | "antigravity";

/** Where a chat runs: in `account`'s pod, on the computer when none, or nowhere, with the reason. */
export type ChatPodAccount = { account?: PodAccount; refused?: string };

/**
 * The pod a Kimi Code or Antigravity chat runs in: for a new chat the account New Task chose, for a follow-up
 * the one its recorded conversation names (`../../sessions/recorded-conversations`). A follow-up never moves to
 * another account, nor to the computer's own sign-in: a chat whose account was removed since is refused.
 */
export function podAccountForChat(agent: RecordedAgent, chosen: AgentAccount | undefined,
  session?: SessionInfo): ChatPodAccount {
  const recorded = session ? recordedConversationSession(agent, session.sessionId) : undefined;
  const id = session ? recorded?.account : chosen?.id;
  if (!id) return {};
  const account = agentAccount(id);
  const label = account?.label ?? recorded?.accountLabel ?? id;
  if (!account || account.agent !== agent || !account.pod) {
    return { refused: `${AGENT_NAMES[agent]} · ${label} is no longer on this computer. `
      + `Start a new chat, in another ${AGENT_NAMES[agent]} account or on this computer.` };
  }
  return { account: { ...account, pod: account.pod } };
}
