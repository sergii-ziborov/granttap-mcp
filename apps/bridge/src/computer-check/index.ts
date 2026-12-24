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

/**
 * Whether this computer is there and what is going on on it, in one small answer from memory: the last load
 * measurement, installed agents, what is left of each limit, and the live chats as their files stand now.
 * It starts no scan, so a computer whose catalog takes a minute still answers at once.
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

export async function checkResult(requestId: string, status: SessionsStatus | undefined): Promise<ComputerCheckResult> {
  const load = latestMachineLoad();
  return {
    type: "computer.check.result", requestId, endpointId: computerId(), machine: computerDisplayName(),
    ...(load ? { load } : {}),
    agents: (status?.agents ?? []).filter(agent => agent.installed).slice(0, 16)
      .map(({ agent, version }) => ({ agent, ...(version ? { version } : {}) })),
    usage: accountLimits(),
    ...(status ? { chats: await checkedChats(status.sessions) } : {}),
    generatedAt: Date.now(),
  };
}

function accountLimits(): ComputerCheckResult["usage"] {
  try { return (readProviderModelCatalog(computerId()).accountUsage ?? []).slice(0, 16); } catch { return []; }
}

async function checkedChats(sessions: SessionInfo[]): Promise<CheckedChat[]> {
  const rows: CheckedChat[] = [];
  for (const known of sessions) {
    // One chat's file at a time, so a long list never holds the connection.
    await new Promise<void>(resolve => setImmediate(resolve));
    let observed: ReturnType<typeof observeSessionExecution>;
    try { observed = observeSessionExecution(known); } catch { /* The catalog's own state stands. */ }
    const session = observed?.session ?? known;
    rows.push({ sessionId: session.sessionId, agent: session.agent, state: session.state,
      lastActivityAt: session.lastActivityAt, tokensSession: Math.max(0, session.tokensSession),
      ...(session.contextTokensUsed != null ? { contextTokensUsed: Math.max(0, session.contextTokensUsed) } : {}),
      ...(observed ? { revision: chatRevision(observed.revision) } : {}) });
  }
  return rows.sort((a, b) => Number(a.state === "idle") - Number(b.state === "idle")
    || b.lastActivityAt - a.lastActivityAt).slice(0, MAX_CHECKED_CHATS);
}
