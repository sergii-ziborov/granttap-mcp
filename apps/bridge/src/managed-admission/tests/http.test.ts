import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { generateKeyPair } from "../../../../../packages/core/crypto";
import type { PeerConfig } from "../../../../../packages/core/relay-client";
import type { TaskDispatch } from "../../../../../packages/protocol/schema";
import { saveAccountLink } from "../../account-recovery/link";
import { activityHTTP } from "../../task-activities/transport";
import { NativeTaskQueueSender } from "../../task-dispatch";
import { relayTaskJobRemote } from "../../task-dispatch/worker/remote";
import { networkRequest, peerJobRequest } from "../../task-network/transport/http";
import { networkFixture } from "../../task-network/tests/fixture";
import { readPeerResources } from "../../task-routing/resources/transport";
import { AccountAdmissionError, usesManagedRelay, managedAdmissionOptions } from "../index";

const account = { accountId: "12345678-1234-4123-8123-123456789012",
  machineId: "22345678-1234-4123-8123-123456789012", machineToken: "A".repeat(43) };
const id = "fixture-job-1";
const job = { jobId: id, token: "fixture" } as TaskDispatch;

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "granttap-http-admission-"));
  const old = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(() => {
    if (old) process.env.GRANTTAP_CONFIG_DIR = old;
    else delete process.env.GRANTTAP_CONFIG_DIR;
    rmSync(root, { recursive: true, force: true });
  });
  const pair = generateKeyPair();
  const config: PeerConfig = { role: "machine", myPublicKey: pair.publicKey, mySecretKey: pair.secretKey,
    peerPublicKey: generateKeyPair().publicKey, room: "ab".repeat(16), pushAuth: "cd".repeat(32),
    relayUrl: "wss://relay.granttap.com", senderId: "fixture", deviceName: "fixture" };
  const requests: { method: string; source: string | null; ticket: string | null; grant: string | null }[] = [];
  const f = { config, root, requests, leases: 0, lifetime: 300_000, unavailable: false, revoked: false,
    reject: false, onLease: (_identity: { room: string; publicKey: string }) => {} };
  const request: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname, headers = new Headers(init?.headers);
    assert.equal(init?.redirect, "error");
    if (path === "/api/account/machine/admission") {
      f.leases++;
      f.onLease(JSON.parse(String(init?.body)));
      if (f.revoked) return new Response(null, { status: 401 });
      if (f.unavailable) return new Response(null, { status: 503 });
      assert.equal(headers.has("X-GrantTap-Admission"), false);
      return Response.json({ ticket: "fixture-" + f.leases, expiresAt: Date.now() + f.lifetime });
    }
    requests.push({ method: init!.method!, source: headers.get("X-GrantTap-Source-Room"),
      ticket: headers.get("X-GrantTap-Admission"), grant: headers.get("Authorization") });
    if (f.reject) return new Response(null, { status: 403 });
    const state = path.endsWith("/claim") ? "accepted" : path.endsWith("/finish") ? "completed"
      : init?.method === "DELETE" ? "cancelled" : "queued";
    return Response.json({ job: { id, state, notBefore: 1, expiresAt: 2 } });
  };
  return Object.assign(f, { request });
}

test("all own-room reads and writes share one short managed HTTP lease", async t => {
  const f = fixture(t), { config, request } = f;
  saveAccountLink(account);
  const remote = relayTaskJobRemote(config, request);
  const activity = activityHTTP(config, request);
  await Promise.all([remote.get(job), activity("subscriptions"), activity("update", {}),
    networkRequest({ ...config, credential: config.pushAuth!, path: "/task-resources/test", method: "PUT" }, request)]);
  await remote.claim(job, "claim-1");
  await remote.finish(job, "completed", undefined, "claim-1");
  const sender = new NativeTaskQueueSender({ root: f.root, config, request });
  const scope = { sessionId: "chat", provider: "codex" as const }, now = Date.now();
  await sender.submit(scope, { type: "user.message", messageId: id, sessionId: "chat", agent: "codex",
    text: "Synthetic", createdAt: now }, now, now);
  await sender.status(scope, id);
  await sender.cancel(scope, id);
  assert.equal(f.leases, 1);
  assert.equal(f.requests.length, 9);
  assert.deepEqual(new Set(f.requests.map(r => r.method)), new Set(["GET", "POST", "PUT", "DELETE"]));
  assert.ok(f.requests.every(r => r.ticket === "fixture-1" && r.grant === "Bearer " + config.pushAuth));
});

test("changing keys, room, account credentials or lease age requires new admission", async t => {
  const f = fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  saveAccountLink(account);
  const read = (override: Partial<PeerConfig> = {}) => relayTaskJobRemote({ ...f.config, ...override }, f.request).get(job);
  await read();
  await read({ room: "second" });
  await read({ myPublicKey: generateKeyPair().publicKey });
  saveAccountLink({ ...account, machineToken: "B".repeat(43) });
  await read();
  t.mock.timers.tick(230_000);
  await read();
  assert.equal(f.leases, 4);
  t.mock.timers.tick(11_000);
  await read();
  f.reject = true;
  for (let i = 0; i < 10; ++i) await assert.rejects(read());
  f.reject = false;
  await read();
  assert.equal(f.leases, 5);
});

test("missing sign-in and an account switch during admission withhold room requests", async t => {
  const f = fixture(t), remote = relayTaskJobRemote(f.config, f.request);
  await assert.rejects(remote.get(job), AccountAdmissionError);
  saveAccountLink(account);
  f.onLease = () => { saveAccountLink({ ...account, machineToken: "C".repeat(43) }); };
  await assert.rejects(remote.get(job));
  assert.equal(f.requests.length, 0);
  await remote.get(job);
  assert.equal(f.leases, 2);
});

test("self-hosted relay traffic never uses machine admission", async t => {
  const f = fixture(t);
  for (const relayUrl of ["wss://own.example", "wss://relay.granttap.com:8443", "wss://relay.granttap.com.example"]) {
    assert.equal(usesManagedRelay(relayUrl), false);
    await relayTaskJobRemote({ ...f.config, relayUrl }, f.request).get(job);
  }
  await networkRequest({ ...f.config, relayUrl: "wss://own.example", credential: "writer:test:fixture",
    path: "/task-jobs/" + id, method: "GET" }, f.request);
  assert.equal(f.requests.length, 4);
  assert.ok(f.requests.every(r => !r.ticket && !r.source));
  assert.equal(f.leases, 0);
});

test("an admission outage cannot cause a second burst of requests to the account service", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = fixture(t), remote = relayTaskJobRemote(f.config, f.request);
  saveAccountLink(account);
  f.unavailable = true;
  await Promise.all(Array.from({ length: 15 }, () => assert.rejects(remote.get(job))));
  t.mock.timers.tick(1_300);
  await assert.rejects(remote.get(job));
  assert.equal(f.leases, 1);
  assert.equal(f.requests.length, 0);
  f.unavailable = false;
  t.mock.timers.tick(30_000);
  assert.equal(await remote.get(job), "queued");
  assert.equal(f.leases, 2);
});

test("managed writer tickets identify the source independently of the destination grant", async t => {
  const f = fixture(t), { peer, cleanup } = networkFixture();
  t.after(cleanup);
  saveAccountLink(account);
  peer.outgoing.relayUrl = f.config.relayUrl;
  const source = { room: f.config.room, myPublicKey: f.config.myPublicKey, role: f.config.role };
  assert.notEqual(source.room, peer.outgoing.room);
  f.onLease = body => assert.deepEqual(body, { room: source.room, publicKey: source.myPublicKey });
  await managedAdmissionOptions(f.config, f.request).upgradeHeaders!();
  await peerJobRequest(peer, id, "GET", undefined, f.request, source);
  await readPeerResources(f.config, peer, { projectId: "project", revision: 1 }, input => networkRequest(input, f.request));
  assert.equal(f.leases, 1);
  assert.equal(f.requests.length, 2);
  assert.ok(f.requests.every(r => r.grant?.startsWith("Bearer writer:") && r.ticket === "fixture-1" && r.source === source.room));
  await assert.rejects(peerJobRequest(peer, id, "GET", undefined, f.request));
  peer.outgoing.relayUrl = "wss://selfhost.example";
  await peerJobRequest(peer, id, "GET", undefined, f.request, source);
  assert.equal(f.requests[2]!.source, null);
  assert.equal(f.requests[2]!.ticket, null);
  assert.equal(f.leases, 1);
});

test("fresh WebSocket checks feed HTTP and a revoked lease immediately stops room reads", async t => {
  const f = fixture(t);
  saveAccountLink(account);
  const socket = managedAdmissionOptions(f.config, f.request);
  const remote = relayTaskJobRemote(f.config, f.request);
  await socket.upgradeHeaders!();
  await remote.get(job);
  await socket.upgradeHeaders!();
  await remote.get(job);
  assert.equal(f.leases, 2);
  assert.deepEqual(f.requests.map(r => r.ticket), ["fixture-1", "fixture-2"]);
  f.revoked = true;
  await assert.rejects(socket.upgradeHeaders!(), AccountAdmissionError);
  await assert.rejects(remote.get(job), AccountAdmissionError);
  assert.equal(f.leases, 3);
  assert.equal(f.requests.length, 2);
});

test("a concurrent socket check cannot cancel a valid HTTP request or another socket check", async t => {
  const f = fixture(t);
  saveAccountLink(account);
  const remote = relayTaskJobRemote(f.config, f.request);
  const socket = managedAdmissionOptions(f.config, f.request);
  await Promise.all([remote.get(job), socket.upgradeHeaders!(), socket.upgradeHeaders!()]);
  assert.equal(f.leases, 1);
  await socket.upgradeHeaders!();
  assert.equal(f.leases, 2, "a later socket upgrade always performs a fresh account check");
});
