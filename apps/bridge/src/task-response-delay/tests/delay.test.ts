import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import type { RelayClient } from "../../../../../packages/core/relay-client";
import { SessionInfo } from "../../../../../packages/protocol/schema";
import { codexActiveTurnStartedAt, observeCodexTurn, type CodexTurnClock } from "../../sessions/scan/codex/turn-state";
import { annotateTaskResponseDelay, publishTaskResponseDelays } from "..";

const minute = 60_000;
const now = 1_800_000_000_000;
const since = now - 30 * minute;
const working: SessionInfo = {
  sessionId: "synthetic-chat", agent: "codex", state: "working", startedAt: now - 60 * minute,
  activeTurnStartedAt: since, lastMessageAt: now - minute, lastActivityAt: now - minute,
  tokensSession: 0, tokensLastTurn: 0,
};

test("a slow active turn does not suggest a restart until its recorded activity is also stale", () => {
  assert.equal(annotateTaskResponseDelay(working, now - 1).responseDelay, undefined);
  const delayed = annotateTaskResponseDelay(working, now);
  assert.deepEqual(SessionInfo.parse(delayed).responseDelay, { since, restartSuggested: false });
  const quiet = annotateTaskResponseDelay({ ...working, state: "idle", lastActivityAt: since }, now);
  assert.deepEqual(quiet.responseDelay, { since, restartSuggested: true });
  assert.equal(annotateTaskResponseDelay({ ...quiet, activeTurnStartedAt: undefined }, now).responseDelay, undefined);
  for (const exclusion of [{ paused: true }, { state: "waiting" as const }, { backgroundTasks: 1 }]) {
    assert.equal(annotateTaskResponseDelay({ ...working, ...exclusion }, now).responseDelay, undefined);
  }
});

test("the Codex clock keeps a real turn start through progress and drops it on completion", () => {
  const clock: CodexTurnClock = {};
  const at = (time: number) => new Date(time).toISOString();
  observeCodexTurn({ type: "event_msg", timestamp: at(since), payload: { type: "task_started" } }, clock);
  observeCodexTurn({ type: "response_item", timestamp: at(now), payload: { type: "function_call" } }, clock);
  assert.equal(codexActiveTurnStartedAt(clock), since);
  observeCodexTurn({ type: "event_msg", timestamp: at(now), payload: { type: "task_complete" } }, clock);
  assert.equal(codexActiveTurnStartedAt(clock, since), undefined);
});

test("notices use the chat's wake route once per phase and retry a failed send", async (t) => {
  const root = mkdtempSync(`${tmpdir()}/granttap-response-delay-`);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const client = { room: "response-delay-test" } as RelayClient;
  const delayed = annotateTaskResponseDelay(working, now);
  const quiet = annotateTaskResponseDelay({ ...working, lastActivityAt: since }, now);
  const ids: string[] = [];
  const options: Parameters<typeof publishTaskResponseDelays>[3] = {
    root,
    send: async (_client, payload, sessionId, recipient, envelope) => {
      assert.equal(payload.type, "agent.event");
      assert.equal(sessionId, working.sessionId);
      assert.equal(recipient, "phone");
      assert.equal(envelope?.wake, true);
      ids.push(envelope!.deliveryId!);
    },
  };
  await publishTaskResponseDelays(client, [delayed], now, { root, send: async () => { throw new Error("offline"); } });
  await publishTaskResponseDelays(client, [delayed], now, options);
  await publishTaskResponseDelays(client, [delayed], now + 1, options);
  await publishTaskResponseDelays(client, [quiet], now + 2, options);
  await publishTaskResponseDelays(client, [quiet], now + 3, options);
  await publishTaskResponseDelays(client, [quiet], now + 25 * 60 * minute, options);
  await publishTaskResponseDelays(client, [delayed], now + 25 * 60 * minute + 1, options);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
});
