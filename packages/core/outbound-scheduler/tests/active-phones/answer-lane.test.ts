/**
 * The phone's "Refresh status" waits fifteen seconds for `device.manage.result`. On the owner's Mac it got no
 * answer while catalogs, which travel in the control lane, queued ahead of it for seventeen phones.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { directLane, OutboundFrameQueue } from "../..";
import { open } from "../../../crypto";
import { RelayClient } from "../../../relay-client";
import type { Payload } from "../../../../protocol/schema";
import { loopbackRelay, ownersPairing, settle } from "./support";

test("an answer one phone waits on goes ahead of queued broadcast controls, which still go ahead of snapshots", async (t) => {
  const writes: string[] = [];
  let release!: () => void, start!: () => void;
  const started = new Promise<void>((resolve) => { start = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  const queue = new OutboundFrameQueue(async (frame) => {
    writes.push(frame);
    if (frame === "in-flight") { start(); await held; }
  }, 0);
  t.after(() => queue.cancel());
  const sent = [queue.send("in-flight")];
  await started;
  sent.push(queue.send("load-report"));
  for (let n = 0; n < 20; n++) sent.push(queue.send(`catalog-${n}`, true));
  sent.push(queue.send("status-answer", "answer"), queue.send("changes-answer", "answer"));
  release();
  await Promise.all(sent);
  assert.deepEqual(writes, ["in-flight", "status-answer", "changes-answer",
    ...Array.from({ length: 20 }, (_, n) => `catalog-${n}`), "load-report"]);
});

test("only a control sealed for the phone that asked is an answer; a transcript page for it stays replaceable", () => {
  const at = Date.now();
  assert.equal(directLane({ type: "device.manage.result", requestId: "r", computerId: "c", action: "status", phase: "running",
    message: "Reading this computer…", createdAt: at }, { urgent: true }), "answer");
  assert.equal(directLane({ type: "approvals.status", pending: [], complete: true, generatedAt: at }, {}), "answer");
  assert.equal(directLane({ type: "session.sealed", sessionId: "s", nonce: "n", box: "b", createdAt: at }, { urgent: true }), "answer");
  assert.equal(directLane({ type: "session.activity", sessionId: "s", agent: "claude", state: "idle", entries: [],
    generatedAt: at }, { reliable: false }), false);
});

test("a status answer overtakes catalogs queued behind a relay that reads slowly", async (t) => {
  const pairing = ownersPairing(Date.now());
  const relay = await loopbackRelay(pairing.keys, 2); // reads the computer's hello, then nothing until open()
  const computer = new RelayClient(pairing.config(relay.url), { peerPresence: pairing.presence });
  t.after(async () => { computer.close(); await relay.close(); });
  await computer.connect();
  await settle(() => relay.uploads.length >= 2);
  relay.uploads.length = 0;
  const catalog: Payload = { type: "sessions.status", machine: "Owner's Mac", sessions: [], generatedAt: Date.now() };
  const catalogs = Array.from({ length: 40 }, () => computer.send({ ...catalog, generatedAt: Date.now() }, "phone",
    { reliable: false }));
  await settle(() => relay.uploads.length >= 16);
  await settle(() => false, 30);
  assert.equal(relay.uploads.length, 16, "sixteen frames are with the relay; the rest wait in the computer's queue");
  const answer = computer.sendToPeer({ type: "device.manage.result", requestId: "status-1", computerId: "owners-mac",
    action: "status", phase: "running", message: "Reading this computer…", createdAt: Date.now() }, pairing.keys[1]!,
  { reliable: false, urgent: true, ttlMs: 60_000 });
  relay.open();
  await Promise.all([answer, ...catalogs]);
  await settle(() => relay.uploads.length >= 81);
  const types = relay.uploads.map((upload) => (open(JSON.parse(upload.frame).nonce, JSON.parse(upload.frame).box,
    pairing.machine.publicKey, pairing.phones[upload.recipient]!.secretKey) as { type?: string } | null)?.type);
  assert.equal(types.indexOf("device.manage.result"), 16, "the first frame after those already with the relay");
  assert.equal(types.filter((type) => type === "sessions.status").length, 80);
});
