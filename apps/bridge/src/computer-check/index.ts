import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import type { RelayClient } from "../../../../packages/core/relay-client";
import type { ChatsRead, CheckedChat, ComputerCheck, ComputerCheckResult, SessionInfo, SessionsStatus }
  from "../../../../packages/protocol/schema";
import { MAX_CHECKED_CHATS } from "../../../../packages/protocol/schema";
import { computerDisplayName } from "../../../../packages/core/computer-name";
import { latestMachineLoad } from "../machine-load";
import { computerId } from "../mesh/identity/computer";
import { readProviderModelCatalog } from "../provider-model-catalog";
import { publishedCatalog } from "../session-catalog";
import { observeSessionExecution } from "../session-catalog/observed-state";
import { chatRevision, readChats } from "./chats";

export { openChats } from "./chats";

/** A question nobody waits for any more is not answered: the phone has asked again since. */
const ANSWER_TTL_MS = 30_000;
/** Leave most of the phone's ten-second deadline for scheduling and delivery. */
const CHAT_CHECK_BUDGET_MS = 1_000;

/**
 * Whether this computer is there and what is going on on it, in one small answer from memory: the last load
 * measurement, installed agents, what is left of each limit, and the live chats. A slow disk can limit
 * how many chats get a fresh reading, but the last published list is already available.
 */
export async function handleComputerCheck(client: RelayClient, request: ComputerCheck,
  peerPublicKey: string | undefined): Promise<boolean> {
  if (!peerPublicKey) return false;
  client.audience?.asksItself(peerPublicKey, true);
  const answer = await checkResult(request.requestId, publishedCatalog(client));
  await client.send(answer, "phone", { peerPublicKey, reliable: false, ttlMs: ANSWER_TTL_MS }).catch(() => {});
  return true;
}

/** The chats a phone names, in one answer; those it already holds unchanged are only listed. */
export async function handleChatsRead(client: RelayClient, request: ChatsRead, peerPublicKey: string | undefined,
  chatOpened: () => void): Promise<boolean> {
  if (!peerPublicKey) return false;
  client.audience?.asksItself(peerPublicKey, true);
  const { answer, opened } = await readChats(client, request);
  await client.send(answer, "phone", { peerPublicKey, reliable: false, ttlMs: ANSWER_TTL_MS }).catch(() => {});
  // A chat on the screen carries its Skills in the next chat list.
  if (opened) chatOpened();
  return true;
}

export async function checkResult(requestId: string, status: SessionsStatus | undefined,
  now = () => performance.now()): Promise<ComputerCheckResult> {
  const deadline = now() + CHAT_CHECK_BUDGET_MS;
  const load = latestMachineLoad();
  return {
    type: "computer.check.result", requestId, endpointId: computerId(), machine: computerDisplayName(),
    ...(load ? { load } : {}),
    agents: (status?.agents ?? []).filter(agent => agent.installed).slice(0, 16)
      .map(({ agent, version }) => ({ agent, ...(version ? { version } : {}) })),
    usage: accountLimits(),
    ...(status ? { chats: await checkedChats(status.sessions, () => now() < deadline) } : {}),
    generatedAt: Date.now(),
  };
}

function accountLimits(): ComputerCheckResult["usage"] {
  try { return (readProviderModelCatalog(computerId()).accountUsage ?? []).slice(0, 16); } catch { return []; }
}

function activeFirst(a: CheckedChat, b: CheckedChat): number {
  return Number(a.state === "idle") - Number(b.state === "idle") || b.lastActivityAt - a.lastActivityAt;
}

async function checkedChats(sessions: SessionInfo[], hasTime: () => boolean): Promise<CheckedChat[]> {
  const rows: CheckedChat[] = [];
  for (const known of [...sessions].sort(activeFirst)) {
    if (hasTime()) await setImmediate();
    // Other work may have used the budget while we yielded. Only observed files get a revision.
    let observed: ReturnType<typeof observeSessionExecution>;
    if (hasTime()) {
      try { observed = observeSessionExecution(known); } catch { /* The catalog's own state stands. */ }
    }
    const session = observed?.session ?? known;
    rows.push({ sessionId: session.sessionId, agent: session.agent, state: session.state,
      lastActivityAt: session.lastActivityAt, tokensSession: Math.max(0, session.tokensSession),
      ...(session.contextTokensUsed != null ? { contextTokensUsed: Math.max(0, session.contextTokensUsed) } : {}),
      ...(observed ? { revision: chatRevision(observed.revision) } : {}) });
  }
  return rows.sort(activeFirst).slice(0, MAX_CHECKED_CHATS);
}
