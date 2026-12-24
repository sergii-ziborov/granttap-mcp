import assert from "node:assert/strict";
import test from "node:test";
import type { RelayClient } from "../../../../../packages/core/relay-client";
import type { SessionActivity, SessionInfo } from "../../../../../packages/protocol/schema";
import { MAX_ANSWER_BYTES, readChats } from "../chats";

const client = {} as RelayClient;
const activity = (sessionId: string, size: number): SessionActivity => ({ type: "session.activity", sessionId, agent: "claude",
  state: "working", generatedAt: 1, entries: [{ id: "a", kind: "message", createdAt: 1, text: "x".repeat(size) }] as never });

const reader = (sizes: Record<string, number>, watched = true) => ({
  find: async (sessionId: string) => sizes[sessionId] == null ? undefined
    : { sessionId, agent: "claude", state: "working" } as SessionInfo,
  observe: (session: SessionInfo) => watched ? { session, revision: `r-${session.sessionId}` } : undefined,
  read: (session: SessionInfo) => activity(session.sessionId, sizes[session.sessionId]!),
});
const ask = (...ids: string[]) => ({ type: "chats.read" as const, requestId: "00000000-0000-4000-8000-000000000001",
  createdAt: 1, chats: ids.map(sessionId => ({ sessionId })) });

test("an answer stops at its size and names what is left; a chat too large for one answer still travels alone", async () => {
  const sizes = { huge: MAX_ANSWER_BYTES * 2, small: 10, half: MAX_ANSWER_BYTES * 0.6, other: MAX_ANSWER_BYTES * 0.6 };
  const alone = await readChats(client, ask("huge", "small"), reader(sizes));
  assert.deepEqual(alone.answer.chats.map(chat => chat.activity.sessionId), ["huge"]);
  assert.deepEqual(alone.answer.remaining, ["small"]);
  const packed = await readChats(client, ask("half", "other", "small"), reader(sizes));
  assert.deepEqual(packed.answer.chats.map(chat => chat.activity.sessionId), ["half", "small"]);
  assert.deepEqual(packed.answer.remaining, ["other"]);
});

test("a chat with no file to watch is compared by its window", async () => {
  const first = await readChats(client, ask("a"), reader({ a: 5 }, false));
  const revision = first.answer.chats[0]!.revision;
  const request = { ...ask("a"), chats: [{ sessionId: "a", revision }] };
  assert.deepEqual((await readChats(client, request, reader({ a: 5 }, false))).answer.unchanged, ["a"]);
  assert.equal((await readChats(client, request, reader({ a: 6 }, false))).answer.chats.length, 1);
});
