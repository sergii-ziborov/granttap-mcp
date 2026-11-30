/**
 * The owner's monitor uploaded 1.88 GB in 25 minutes, still 2.4 MB/s, because every broadcast was sealed and
 * sent once for each of the pairing's 17 phone keys, fifteen of them left by reinstalls, builds and sign-ins.
 * These tests drive a real computer `RelayClient` (and a real phone client) through a relay on a local socket.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { MachineLoad, Payload, SessionInfo } from "../../../../protocol/schema";
import { RelayClient } from "../../../relay-client";
import { sendSessionPayload } from "../../../../../apps/bridge/src/host/session-keys";
import { DAY, loopbackRelay, ownersPairing, recipients, settle, type Upload } from "./support";

const directory = mkdtempSync(join(tmpdir(), "granttap-active-phones-"));
const prior = process.env.GRANTTAP_CONFIG_DIR;
process.env.GRANTTAP_CONFIG_DIR = directory; // chat keys are kept here
test.after(() => {
  if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = prior;
  rmSync(directory, { recursive: true, force: true });
});

const now = Date.now();
const session = (index: number): SessionInfo => ({ sessionId: `chat-${String(index).padStart(4, "0")}-${"a".repeat(28)}`,
  agent: index % 2 ? "claude" : "codex", title: `Fixture chat ${index} about the release train and its checks`,
  cwd: `/Users/fixture/dev/project-${index % 7}`, model: "fixture-model", summary: "x".repeat(600),
  state: index % 5 ? "idle" : "working", startedAt: now - DAY, lastActivityAt: now - index * 60_000,
  tokensSession: 120_000 + index, tokensLastTurn: 4_000 });
const catalog = (): Extract<Payload, { type: "sessions.status" }> => ({ type: "sessions.status", machine: "Owner's Mac",
  sessions: Array.from({ length: 40 }, (_, n) => session(n)), generatedAt: Date.now() });
const load = (n: number): MachineLoad => ({ type: "machine.load", machine: "Owner's Mac", monitorCpuPercent: n % 100,
  monitorMemoryBytes: 1_000_000 + n, agents: [], generatedAt: Date.now() });
const head = (n: number): Payload => ({ type: "session.activity", sessionId: "chat-head-fixture", agent: "claude", state: "idle",
  entries: [], generatedAt: now + n });

/** One publish round as the monitor does it: liveness, approvals, the catalog, a load report and a chat head. */
async function publishRound(client: RelayClient, n: number): Promise<void> {
  await client.send({ type: "machine.heartbeat", machine: "Owner's Mac", createdAt: Date.now() }, "phone", { reliable: false });
  await client.send({ type: "approvals.status", pending: [], complete: true, generatedAt: Date.now() }, "phone", { reliable: false });
  await client.send(catalog(), "phone", { reliable: false });
  await client.send(load(n), "phone", { reliable: false });
  await sendSessionPayload(client, head(n), "chat-head-fixture", "phone", { reliable: false });
}

async function connected(withPresence = true) {
  const pairing = ownersPairing(now);
  const relay = await loopbackRelay(pairing.keys);
  const computer = new RelayClient(pairing.config(relay.url), withPresence ? { peerPresence: pairing.presence } : {});
  await computer.connect();
  // The computer's own hello goes first; nothing below counts it.
  await settle(() => computer.supportsRetainedState && relay.uploads.length >= (withPresence ? 2 : 17));
  relay.uploads.length = 0;
  return { pairing, relay, computer };
}

async function measure(withPresence: boolean): Promise<{ frames: number; bytes: number; reached: number[] }> {
  const { relay, computer } = await connected(withPresence);
  try {
    for (let n = 0; n < 10; n++) await publishRound(computer, n);
    await settle(() => false, 100);
    const sum = (uploads: Upload[]) => uploads.reduce((total, upload) => total + upload.bytes, 0);
    return { frames: relay.uploads.length, bytes: sum(relay.uploads), reached: recipients(relay.uploads) };
  } finally { computer.close(); await relay.close(); }
}

test("ten publish rounds to a pairing of seventeen phones upload for the two that listen, not for all seventeen", async (t) => {
  const before = await measure(false);
  const after = await measure(true);
  t.diagnostic(`before: ${before.frames} frames, ${before.bytes} bytes to ${before.reached.length} phones`);
  t.diagnostic(`after: ${after.frames} frames, ${after.bytes} bytes to ${after.reached.length} phones`);
  assert.deepEqual(before.reached, Array.from({ length: 17 }, (_, index) => index), "before: every key the pairing accepts");
  assert.deepEqual(after.reached, [0, 1], "after: the first pairing and the phone in use");
  assert.equal(after.frames * 17, before.frames * 2, "each broadcast is sealed twice instead of seventeen times");
  assert.ok(after.bytes / before.bytes < 0.12, `${after.bytes} of ${before.bytes} bytes`);
});

test("a phone back after twelve days says hello, joins the audience, and gets the catalog and the chat head it missed", async (t) => {
  const { pairing, relay, computer } = await connected();
  const stale = 10; // last heard twelve days ago
  const phone = new RelayClient(pairing.phoneConfig(stale, relay.url));
  t.after(async () => { phone.close(); computer.close(); await relay.close(); });
  await sendSessionPayload(computer, head(0), "chat-head-fixture", "phone", { reliable: false });
  await computer.send(catalog(), "phone", { reliable: false });
  await settle(() => relay.uploads.length >= 6);
  assert.deepEqual(recipients(relay.uploads), [0, 1], "while it is away nothing is sealed for it");

  const hello = computer.waitFor((p): p is Extract<Payload, { type: "hello" }> => p.type === "hello", 2_000);
  const heads = phone.waitFor((p): p is Extract<Payload, { type: "session.activity" }> => p.type === "session.activity", 2_000);
  const catalogs = phone.waitFor((p): p is Extract<Payload, { type: "sessions.status" }> => p.type === "sessions.status", 2_000);
  await phone.connect();
  await hello;
  relay.uploads.length = 0;
  // The same head, which the relay already holds for the phones that listened, goes again for this one.
  await sendSessionPayload(computer, head(0), "chat-head-fixture", "phone", { reliable: false });
  await computer.send(catalog(), "phone", { reliable: false });
  assert.equal((await catalogs).sessions.length, 40, "the returning phone opens the whole catalog");
  assert.equal((await heads).sessionId, "chat-head-fixture", "and the chat head under its granted key");
  assert.deepEqual(recipients(relay.uploads), [0, 1, stale]);
});

test("an answer to one phone reaches it however long it was away, and an approval still reaches every phone", async (t) => {
  const { pairing, relay, computer } = await connected();
  t.after(async () => { computer.close(); await relay.close(); });
  await computer.sendToPeer({ type: "device.manage.result", requestId: "status-1", computerId: "owners-mac", action: "status",
    phase: "completed", message: "Computer status refreshed.", createdAt: Date.now() }, pairing.keys[16]!, { urgent: true });
  await settle(() => relay.uploads.length >= 1);
  assert.deepEqual(recipients(relay.uploads), [16], "the status answer goes to the phone silent forty days that asked");

  relay.uploads.length = 0;
  await sendSessionPayload(computer, { type: "approval.request", requestId: "approval-1", agent: "claude", kind: "permission",
    tool: "Bash", title: "Run the release checks", risk: "low", sessionId: "chat-approval", createdAt: Date.now() },
  "chat-approval", "phone", { ttlMs: 60_000, wake: true, deliveryId: "approval-1" });
  await settle(() => relay.uploads.length >= 34);
  await settle(() => false, 50);
  assert.deepEqual(recipients(relay.uploads), Array.from({ length: 17 }, (_, index) => index),
    "the approval and its key grant reach every phone the pairing accepts: any of them may be the one in a hand now");
  assert.equal(relay.uploads.length, 34, "one key grant and one sealed request each");

  relay.uploads.length = 0;
  await computer.send({ type: "approval.resolved", requestId: "approval-1", status: "applied", decision: "allow",
    resolvedAt: Date.now() }, "phone", { ttlMs: 60_000 });
  await settle(() => relay.uploads.length >= 17);
  await settle(() => false, 50);
  assert.equal(relay.uploads.length, 17, "its resolution follows it, so no phone keeps a card answered elsewhere");
});
