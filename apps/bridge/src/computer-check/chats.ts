import { createHash } from "node:crypto";
import type { RelayClient } from "../../../../packages/core/relay-client";
import type { ChatsRead, ChatsReadResult, SessionActivity, SessionInfo } from "../../../../packages/protocol/schema";
import { cachedSessionActivity } from "../monitor/support/session-activity";
import { observeSessionExecution } from "../session-catalog/observed-state";
import { publishedSession } from "../session-catalog";
import { activityWithImages } from "../session-images";
import { findSessionCooperatively } from "../sessions";

/** One answer stays well under a frame a slow phone connection takes at once. The first chat always fits. */
export const MAX_ANSWER_BYTES = 1_000_000;
/** The phone asks for a chat on its screen every five seconds; silence this long means it was closed. */
export const OPEN_CHAT_WINDOW_MS = 60_000;

const opened = new WeakMap<RelayClient, Map<string, number>>();

/** Chats a phone has on its screen now. */
export function openChats(client: RelayClient, now = Date.now()): string[] {
  const chats = opened.get(client);
  if (!chats) return [];
  for (const [id, at] of chats) if (now - at > OPEN_CHAT_WINDOW_MS) chats.delete(id);
  return [...chats.keys()];
}

function noteOpen(client: RelayClient, sessionId: string): boolean {
  const known = openChats(client).includes(sessionId);
  const chats = opened.get(client) ?? new Map<string, number>();
  opened.set(client, chats);
  chats.set(sessionId, Date.now());
  return !known;
}

/** Says only that something changed, never what file a chat is kept in. */
export function chatRevision(source: string): string {
  return createHash("sha256").update(source).digest("hex").slice(0, 16);
}

type ChatReader = {
  find: (sessionId: string) => Promise<SessionInfo | undefined>;
  observe: typeof observeSessionExecution;
  read: (session: SessionInfo, revision?: string) => SessionActivity;
};

const nativeReader = (client: RelayClient): ChatReader => ({
  find: async sessionId => publishedSession(client, sessionId) ?? await findSessionCooperatively(sessionId),
  observe: observeSessionExecution,
  read: (session, revision) => activityWithImages(cachedSessionActivity(session, false, revision), session),
});

/** Reads each named chat once, leaves out the unchanged ones, and stops at the size of one answer. */
export async function readChats(client: RelayClient, request: ChatsRead, reader = nativeReader(client)):
Promise<{ answer: ChatsReadResult; opened: boolean }> {
  const answer: ChatsReadResult = { type: "chats.read.result", requestId: request.requestId, chats: [],
    unchanged: [], remaining: [], missing: [], generatedAt: Date.now() };
  let bytes = 0, newlyOpened = false;
  for (const { sessionId, revision: held } of request.chats) {
    await new Promise<void>(resolve => setImmediate(resolve));
    try {
      const known = await reader.find(sessionId);
      if (!known) { answer.missing.push(sessionId); continue; }
      if (request.open && noteOpen(client, sessionId)) newlyOpened = true;
      const observed = reader.observe(known);
      let revision = observed ? chatRevision(observed.revision) : undefined;
      if (revision && revision === held) { answer.unchanged.push(sessionId); continue; }
      if (bytes >= MAX_ANSWER_BYTES) { answer.remaining.push(sessionId); continue; }
      const activity = reader.read(observed?.session ?? known, observed?.revision);
      // Without a file to watch, the window itself says whether it changed.
      revision ??= chatRevision(JSON.stringify([activity.state, activity.entries]));
      if (revision === held) { answer.unchanged.push(sessionId); continue; }
      const size = Buffer.byteLength(JSON.stringify(activity));
      if (bytes && bytes + size > MAX_ANSWER_BYTES) { answer.remaining.push(sessionId); continue; }
      bytes += size;
      answer.chats.push({ revision, activity });
    } catch { answer.missing.push(sessionId); }
  }
  return { answer, opened: newlyOpened };
}
