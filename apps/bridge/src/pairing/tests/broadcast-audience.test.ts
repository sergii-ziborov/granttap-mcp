/**
 * Which phones a computer's broadcasts reach, as every machine-side process decides it from the pairing on disk
 * (`machine.json`) and the phones' last-seen times (`presence.json`), and how the monitor's own router brings a
 * phone that was away back into it.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { generateKeyPair } from "../../../../../packages/core/crypto";
import { RelayClient, type PeerConfig } from "../../../../../packages/core/relay-client";
import type { Payload } from "../../../../../packages/protocol/schema";
import { loopbackRelay, recipients, settle }
  from "../../../../../packages/core/outbound-scheduler/tests/active-phones/support";

const dir = mkdtempSync(join(tmpdir(), "granttap-broadcast-audience-"));
const prior = process.env.GRANTTAP_CONFIG_DIR;
process.env.GRANTTAP_CONFIG_DIR = dir;
const { controllerPresence, controllerRelayOptions } = await import("../controllers");
const presence = await import("../presence");
const { saveConfig, machineConfigPath } = await import("../../config");
const { handleMonitorMessage } = await import("../../monitor/handlers/inbound");
test.after(() => {
  if (prior === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = prior;
  rmSync(dir, { recursive: true, force: true });
});

const HOUR = 3_600_000, DAY = 24 * HOUR, now = Date.now();
const machine = generateKeyPair(), phones = Array.from({ length: 17 }, () => generateKeyPair());
const keys = phones.map((phone) => phone.publicKey);
const config = (relayUrl: string, primary = 0): PeerConfig => ({ relayUrl, room: "owners-room", role: "machine",
  deviceName: "Owner's Mac", senderId: "machine", myPublicKey: machine.publicKey, mySecretKey: machine.secretKey,
  peerPublicKey: keys[primary]!, extraPeerPublicKeys: keys.filter((_, index) => index !== primary) });
const catalog = (): Payload => ({ type: "sessions.status", machine: "Owner's Mac", sessions: [], generatedAt: Date.now() });

/** The owner's pairing: the first one seen ten hours ago, one in use, fourteen gone two to twelve days, one forty days. */
function pairing(relayUrl: string): PeerConfig {
  saveConfig(machineConfigPath(), config(relayUrl));
  writeFileSync(join(dir, "pending-controllers.json"), "[]\n");
  presence.resetPhoneSeenThrottle();
  presence.recordPhoneSeen(now - 10 * HOUR, keys[0]);
  presence.recordPhoneSeen(now - 60_000, keys[1]);
  for (let index = 2; index < 16; index++) presence.recordPhoneSeen(now - (2 + (index % 11)) * DAY, keys[index]);
  presence.recordPhoneSeen(now - 40 * DAY, keys[16]);
  return config(relayUrl);
}

async function broadcastTo(cfg: PeerConfig, relay: Awaited<ReturnType<typeof loopbackRelay>>, payload: Payload,
  options: Parameters<RelayClient["send"]>[2] = { reliable: false }): Promise<number[]> {
  const client = new RelayClient(cfg, controllerRelayOptions(cfg)); // a process that has heard nothing yet, like a hook
  try {
    await client.connect();
    await settle(() => relay.uploads.length > 0);
    await settle(() => false, 30);
    relay.uploads.length = 0;
    await client.send(payload, "phone", options);
    await settle(() => false, 30);
    return recipients(relay.uploads.filter(upload => upload.to === "phone"));
  } finally { client.close(); }
}

test("a process that heard no phone yet takes who listens from the pairing and presence on disk", async (t) => {
  const relay = await loopbackRelay(keys);
  t.after(() => relay.close());
  const cfg = pairing(relay.url);
  const read = controllerPresence(cfg)()!;
  assert.equal(read.primary, keys[0]);
  assert.equal(read.lastSeenAt(keys[1]!), now - 60_000);
  assert.deepEqual(await broadcastTo(cfg, relay, catalog()), [0, 1], "a catalog: the first pairing and the phone in use");
  assert.deepEqual(await broadcastTo(cfg, relay, { type: "approval.request", requestId: "hook-approval", agent: "codex",
    kind: "permission", tool: "shell", title: "Run the release checks", risk: "low", createdAt: Date.now() },
  { ttlMs: 60_000, wake: true }), Array.from({ length: 17 }, (_, index) => index),
  "an approval from a hook: every phone the pairing accepts, the one silent forty days too");
});

test("the monitor's router hears a returning phone, answers its refresh with approvals and the catalog, and every process counts it again", async (t) => {
  const relay = await loopbackRelay(keys);
  const cfg = pairing(relay.url);
  const computer = new RelayClient(cfg, controllerRelayOptions(cfg));
  const returning = 10; // last heard twelve days ago
  const phone = new RelayClient({ relayUrl: relay.url, room: "owners-room", role: "phone", deviceName: "Owner's iPad",
    senderId: "ipad", myPublicKey: keys[returning]!, mySecretKey: phones[returning]!.secretKey, peerPublicKey: machine.publicKey });
  t.after(async () => { phone.close(); computer.close(); await relay.close(); });
  computer.onMessage((payload, peerPublicKey) => handleMonitorMessage(computer, payload, { leadership: { acquire: () => true },
    subscriptions: new Set(), peerPublicKey, publish: async () => { await computer.send(catalog(), "phone", { reliable: false }); } }));
  await computer.connect();
  const approvals = phone.waitFor((p): p is Extract<Payload, { type: "approvals.status" }> => p.type === "approvals.status", 3_000);
  const catalogs = phone.waitFor((p): p is Extract<Payload, { type: "sessions.status" }> => p.type === "sessions.status", 3_000);
  await phone.connect();
  await settle(() => (presence.readControllerLastSeenAt(keys[returning]!) ?? 0) >= now);
  await phone.send({ type: "sessions.refresh", createdAt: Date.now() }, "machine");
  assert.deepEqual((await approvals).pending, [], "its refresh is answered with the approvals waiting (none)");
  assert.equal((await catalogs).machine, "Owner's Mac", "and with the catalog it had missed");
  assert.ok((presence.readControllerLastSeenAt(keys[returning]!) ?? 0) >= now, "its hello was recorded for every process");
  assert.deepEqual(await broadcastTo(cfg, relay, catalog()), [0, 1, returning], "a hook started now counts it too");
});

test("when the first place goes to another phone, that phone is the one that always listens", async (t) => {
  const relay = await loopbackRelay(keys);
  t.after(() => relay.close());
  const started = pairing(relay.url);
  // The first pairing removed; its place went to phone 16, as `paired-phones/removal.ts` hands it over.
  saveConfig(machineConfigPath(), { ...config(relay.url, 16), extraPeerPublicKeys: keys.slice(1, 16) });
  assert.equal(controllerPresence(started)()!.primary, keys[16]);
  assert.deepEqual(await broadcastTo(started, relay, catalog()), [1, 16],
    "a process started before the change follows the file: the removed key hears nothing, the new first one hears all");
});
