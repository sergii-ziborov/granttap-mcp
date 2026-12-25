import type { RelayClient } from "../../../../../packages/core/relay-client";
import { publishClaudeOpenQuestions } from "../../claude-open-questions";
import { publishCodexQuestions } from "../../codex-questions";
import { publishedCatalog } from "../../session-catalog";
import { startPublishLoop } from "../support/publish-loop";

/** Questions agents ask in their chats reach the phone whether or not the app is open: they wake it. */
export function startQuestionLoop(client: RelayClient, leadership: { acquire: () => boolean }, subscriptions: Set<string>) {
  return startPublishLoop({
    connected: () => client.isConnected,
    intervalMs: 2_000,
    immediate: true,
    publish: async () => {
      if (!leadership.acquire()) return;
      const known = publishedCatalog(client);
      if (!known) return;
      const history = known.history ?? [];
      await publishCodexQuestions(client, [...known.sessions,
        ...history.filter(s => subscriptions.has(s.sessionId))]).catch(() => {});
      // A Claude chat can wait on its question long after it leaves the live list.
      await publishClaudeOpenQuestions(client, [...known.sessions, ...history]).catch(() => {});
    },
  });
}

/** What still waits for an answer, for a phone that has just opened the app. */
export async function replayNativeQuestions(client: RelayClient, peerPublicKey: string) {
  const known = publishedCatalog(client);
  if (!known) return;
  await publishCodexQuestions(client, known.sessions, { replay: true, peerPublicKey }).catch(() => {});
  await publishClaudeOpenQuestions(client, [...known.sessions, ...(known.history ?? [])],
    { replay: true, peerPublicKey }).catch(() => {});
}
