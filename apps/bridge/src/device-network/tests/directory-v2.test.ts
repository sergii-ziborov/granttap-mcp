import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { generateKeyPair, open } from "../../../../../packages/core/crypto";
import { saveConfig } from "../../config/access/pairing";
import { machineConfigPath } from "../../config/runtime/paths";
import { saveAccountLink } from "../../account-recovery/link";
import { rememberPendingController } from "../../pairing/controllers";
import { directEndpointRecordV2, endpointPublishCycle, publishEndpoint, type LocalAnnouncement } from "../directory";

const pin = "ab".repeat(32);

function pairedMachine() {
  const machine = generateKeyPair(), phone = generateKeyPair(), other = generateKeyPair();
  const config = { relayUrl: "ws://127.0.0.1:3202", directoryUrl: "wss://relay.granttap.com",
    room: "ef".repeat(16), role: "machine" as const, senderId: "machine", deviceName: "test",
    myPublicKey: machine.publicKey, mySecretKey: machine.secretKey,
    peerPublicKey: phone.publicKey, extraPeerPublicKeys: [other.publicKey], pushAuth: "cd".repeat(32) };
  process.env.GRANTTAP_CONFIG_DIR = mkdtempSync(join(tmpdir(), "granttap-directory-v2-"));
  saveConfig(machineConfigPath(), config);
  saveAccountLink({ accountId: "12345678-1234-4123-8123-123456789012",
    machineId: "22345678-1234-4123-8123-123456789012", machineToken: "A".repeat(43) });
  rememberPendingController(config.room, other.publicKey, Date.now() + 300_000);
  return { config, machine, controllers: [phone, other] };
}

type Sent = { url: URL; body: { nonce: string; box: string; expiresAt: number }; raw: string };
const recorder = (sent: Sent[]) => async (url: string | URL | Request, init?: RequestInit) => {
  if (new URL(String(url)).pathname === "/api/account/machine/admission") {
    return Response.json({ ticket: "fixture-ticket", expiresAt: Date.now() + 60_000 });
  }
  assert.equal(new Headers(init?.headers).get("X-GrantTap-Admission"), "fixture-ticket");
  assert.equal(init?.redirect, "error");
  sent.push({ url: new URL(String(url)), body: JSON.parse(String(init?.body)), raw: String(init?.body) });
  return new Response("{}", { status: 200 });
};
type Opened = { relayUrl: string; candidates: unknown[] };
const opened = (sent: Sent, publicKey: string, secretKey: string) =>
  open(sent.body.nonce, sent.body.box, publicKey, secretKey) as Opened;
const recipient = (text: string) => createHash("sha256").update(text).digest("hex");

test("a local endpoint publishes a sealed v2 record and a v1 record for each controller", async () => {
  const { config, machine, controllers } = pairedMachine();
  const local: LocalAnnouncement = { tlsSha256: pin, candidates: [
    { url: "wss://192.168.1.20:3201", kind: "lan" }, { url: "wss://100.100.1.1:3201", kind: "tailscale" },
    { url: "wss://mac.example", kind: "explicit" }] };
  const sent: Sent[] = [];
  await publishEndpoint(config, recorder(sent), 1_000_000, local);
  assert.equal(sent.length, 4);
  for (const [index, phone] of controllers.entries()) {
    const [v2, v1] = [sent[index * 2]!, sent[index * 2 + 1]!];
    for (const request of [v2, v1]) {
      assert.equal(request.url.origin + request.url.pathname, "https://relay.granttap.com/endpoint");
      assert.equal(request.url.searchParams.get("room"), config.room);
      assert.equal(request.raw.includes("192.168"), false);
      assert.equal(request.raw.includes(pin), false);
      assert.ok(request.raw.length <= 12_000);
      assert.equal(request.body.expiresAt, 1_600_000);
    }
    assert.equal(v2.url.searchParams.get("recipient"), recipient(`${phone.publicKey}:${machine.publicKey}:v2`));
    assert.equal(v1.url.searchParams.get("recipient"), recipient(`${phone.publicKey}:${machine.publicKey}`));
    assert.deepEqual(open(v2.body.nonce, v2.body.box, machine.publicKey, phone.secretKey), {
      schema: "granttap.direct-endpoint.v2", room: config.room, expiresAt: 1_600_000,
      candidates: local.candidates, tlsSha256: pin });
    assert.deepEqual(open(v1.body.nonce, v1.body.box, machine.publicKey, phone.secretKey), {
      schema: "granttap.direct-endpoint.v1", relayUrl: "wss://mac.example", room: config.room, expiresAt: 1_600_000 });
  }
});

test("without an explicit endpoint v1 carries the first candidate, and none when there is no candidate", async () => {
  const { config, machine, controllers } = pairedMachine();
  const sent: Sent[] = [];
  await publishEndpoint(config, recorder(sent), 1_000_000, { tlsSha256: pin, candidates: [
    { url: "wss://10.0.0.7:3201", kind: "lan" }, { url: "wss://[2a02::1]:3201", kind: "ipv6" }] });
  assert.equal(opened(sent[1]!, machine.publicKey, controllers[0]!.secretKey).relayUrl,
    "wss://10.0.0.7:3201");
  sent.length = 0;
  await publishEndpoint(config, recorder(sent), 1_000_000, { tlsSha256: pin, candidates: [] });
  assert.equal(sent.length, 2, "only the v2 record, which tells the phone there is no address now");
  assert.deepEqual(opened(sent[0]!, machine.publicKey, controllers[0]!.secretKey).candidates, []);
});

test("a loopback route is never announced, and an invalid fingerprint is refused", async () => {
  const { config } = pairedMachine();
  const sent: Sent[] = [];
  await publishEndpoint(config, recorder(sent), 1_000_000);
  await publishEndpoint({ ...config, relayUrl: "ws://localhost:3202" }, recorder(sent), 1_000_000);
  assert.equal(sent.length, 0);
  await assert.rejects(publishEndpoint(config, recorder(sent), 1_000_000,
    { tlsSha256: "AB".repeat(32), candidates: [] }), /fingerprint/);
  assert.equal(sent.length, 0);
});

test("the v2 record bounds its candidates so the sealed body stays within the directory limit", async () => {
  const long = (index: number) => `wss://${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.example${index}:3201/${"p".repeat(300)}`;
  const candidates = Array.from({ length: 20 }, (_, index) => ({ url: long(index), kind: "explicit" as const }));
  const record = directEndpointRecordV2("ef".repeat(16), 5, { tlsSha256: pin, candidates });
  assert.equal(record.candidates.length, 8);
  assert.ok(record.candidates.every((item) => item.url.length <= 512));
  const { config, machine, controllers } = pairedMachine();
  const sent: Sent[] = [];
  await publishEndpoint(config, recorder(sent), 1_000_000, { tlsSha256: pin,
    candidates: Array.from({ length: 20 }, (_, index) => ({ url: `wss://${"h".repeat(240)}${index}.example:65535`, kind: "lan" as const })) });
  assert.equal(opened(sent[0]!, machine.publicKey, controllers[0]!.secretKey).candidates.length, 8);
  assert.ok(sent[0]!.raw.length <= 12_000);
  assert.ok(Buffer.from(sent[0]!.body.box, "base64").length <= 8_192);
});

test("the publish cycle republishes on a candidate change and every five minutes, and never when not listening", async () => {
  const { config } = pairedMachine();
  let current: LocalAnnouncement | null = { tlsSha256: pin, candidates: [{ url: "wss://10.0.0.7:3201", kind: "lan" }] };
  const published: LocalAnnouncement[] = [];
  let fail = false;
  const tick = endpointPublishCycle(config, async () => current, async (_config, local) => {
    if (fail) throw new Error("directory offline");
    published.push(local!);
  }, () => false);
  assert.equal(await tick(0), true);
  assert.equal(await tick(10_000), false);
  current = { ...current, candidates: [{ url: "wss://10.0.0.8:3201", kind: "lan" }] };
  assert.equal(await tick(20_000), true, "the network changed");
  assert.equal(await tick(70_000), false);
  assert.equal(await tick(80_000), false);
  assert.equal(await tick(319_999), false);
  assert.equal(await tick(320_000), true, "five minutes since the last announcement");
  fail = true;
  assert.equal(await tick(330_000), false);
  current = { ...current, candidates: [] };
  assert.equal(await tick(340_000), false);
  fail = false;
  assert.equal(await tick(350_000), false);
  assert.equal(await tick(370_000), true, "a failed announcement is retried after 30 s");
  current = null;
  assert.equal(await tick(500_000), false);
  assert.equal(published.length, 4);
  const plain = endpointPublishCycle({ ...config, relayUrl: "wss://mac.example" }, undefined, async () => {},
    () => false);
  assert.equal(await plain(0), true);
  assert.equal(await plain(30_000), false);
  assert.equal(await plain(60_000), false);
  assert.equal(await plain(300_000), true);
});

test("without a phone the record is only kept alive, and a new address is still announced at once", async () => {
  const { config } = pairedMachine(), minute = 60_000;
  let current: LocalAnnouncement = { tlsSha256: pin, candidates: [{ url: "wss://10.0.0.7:3201", kind: "lan" }] };
  let away = true;
  const at: number[] = [];
  const tick = endpointPublishCycle(config, async () => current, async () => {}, () => away);
  for (let now = 0; now <= 24 * minute; now += 10_000) if (await tick(now)) at.push(now / minute);
  assert.equal(at.length, 4);
  assert.ok(at.slice(1).every((value, index) => value - at[index]! < 9), "a record lives ten minutes");
  current = { ...current, candidates: [{ url: "wss://10.0.0.8:3201", kind: "lan" }] };
  assert.equal(await tick(24 * minute + 10_000), true);
  away = false;
  assert.equal(await tick(25 * minute + 10_000), false, "a returning phone does not cause extra traffic");
  assert.equal(await tick(29 * minute + 10_000), true);
});

test("only an authenticated successful hosted publication can wake the computer, once per batch", async () => {
  const { config } = pairedMachine();
  const local: LocalAnnouncement = { tlsSha256: pin, candidates: [{ kind: "lan", url: "wss://10.0.0.7:3201" }] };
  let calls = 0;
  const wake = () => { calls++; };
  const reply = (status: number, flag: string): typeof fetch => async (url, init) => {
    const address = new URL(String(url));
    if (address.pathname === "/api/account/machine/admission") {
      return Response.json({ ticket: "fixture-ticket", expiresAt: Date.now() + 60_000 });
    }
    if (address.origin === "https://relay.granttap.com") {
      assert.equal(new Headers(init?.headers).get("X-GrantTap-Admission"), "fixture-ticket");
    }
    return new Response("{}", { status, headers: { "X-GrantTap-Address-Lookup": flag } });
  };
  for (const directoryUrl of ["wss://own.example", "wss://relay.granttap.com.other.example"]) {
    await publishEndpoint({ ...config, directoryUrl }, reply(200, "1"), 0, local, wake);
  }
  await assert.rejects(publishEndpoint(config, reply(403, "1"), 0, local, wake), /refused/);
  await publishEndpoint(config, reply(200, "0"), 0, local, wake);
  await publishEndpoint(config, async url => new URL(String(url)).pathname === "/api/account/machine/admission"
    ? Response.json({ ticket: "fixture-ticket", expiresAt: Date.now() + 60_000 })
    : { ok: true } as Response, 0, local, wake);
  assert.equal(calls, 0);
  await publishEndpoint(config, reply(200, "1"), 0, local, wake);
  assert.equal(calls, 1);
});

test("publishers sharing the same pairing coalesce active and completed requests across restarts", async () => {
  const { config } = pairedMachine();
  let sent = 0;
  const local: LocalAnnouncement = { tlsSha256: pin, candidates: [{ kind: "lan", url: "wss://10.0.0.7:3201" }] };
  const make = (cfg = config) => endpointPublishCycle(cfg, async () => local, async () => { sent++; }, () => false);
  const ticks = [make(), make(), make()];
  assert.deepEqual(await Promise.all(ticks.map(tick => tick(0))), [true, false, false]);
  assert.equal(await make()(200_000), false);
  assert.equal(await make()(300_000), true);
  local.tlsSha256 = "ce".repeat(32);
  assert.equal(await make()(310_000), true, "a changed TLS identity is announced promptly");
  assert.equal(await make({ ...config, extraPeerPublicKeys: [] })(320_000), true, "new receiver set");
  assert.equal(sent, 4);
});

test("an unavailable directory backs off even if the publisher restarts or the interface changes", async () => {
  const { config } = pairedMachine();
  const sent: number[] = [];
  for (let now = 0; now <= 760_000; now += 10_000) {
    const local: LocalAnnouncement = { tlsSha256: pin, candidates: [
      { kind: "lan", url: "wss://10.0.0." + (1 + now / 10_000) + ":3201" }] };
    const tick = endpointPublishCycle(config, async () => local, async () => {
      sent.push(now);
      throw new Error("unavailable");
    }, () => false);
    assert.equal(await tick(now), false);
  }
  assert.deepEqual(sent, [0, 30_000, 90_000, 210_000, 450_000, 750_000]);
});

test("a lookup observed by a sibling process wakes an existing publisher exactly once and is never replayed", async () => {
  const { config: paired } = pairedMachine();
  const config = { ...paired, relayUrl: "wss://mac.example" };
  const wakes: string[] = [];
  const make = (name: string) => endpointPublishCycle(config, undefined, async (_cfg, _local, requested) => {
    requested();
  }, () => false, () => { wakes.push(name); });
  const monitor = make("monitor");
  const suspended = make("suspended");
  assert.equal(await make("helper")(0), true);
  assert.equal(await monitor(30_000), false);
  assert.equal(await monitor(60_000), false);
  assert.equal(await make("restarted")(30_000), false);
  assert.equal(await suspended(120_000), false);
  assert.deepEqual(wakes, ["helper", "monitor"]);
});

test("a stalled batch cannot overwrite a replacement's successful network change", async () => {
  const { config } = pairedMachine();
  const local: LocalAnnouncement = { tlsSha256: pin, candidates: [] };
  let done!: () => void;
  const started = new Promise<void>(resolve => { done = resolve; });
  let release!: () => void;
  const stalled = new Promise<void>(resolve => { release = resolve; });
  const first = endpointPublishCycle(config, async () => local, async () => {
    done();
    await stalled;
    throw new Error("timed out");
  }, () => false);
  const pending = first(0);
  await started;
  const changed = endpointPublishCycle(config, async () => ({ ...local, tlsSha256: "da".repeat(32) }),
    async () => {}, () => false);
  assert.equal(await changed(110_000), false);
  assert.equal(await changed(120_000), true);
  release();
  assert.equal(await pending, false);
  assert.equal(await changed(180_000), false);
  assert.equal(await changed(420_000), true);
});

test("a read-only cache still paces a working publisher in memory", async t => {
  const { config } = pairedMachine();
  const dir = process.env.GRANTTAP_CONFIG_DIR!;
  t.after(() => { process.env.GRANTTAP_CONFIG_DIR = dir; });
  // Use a file where a directory is required. This also works when tests run with elevated privileges.
  process.env.GRANTTAP_CONFIG_DIR = machineConfigPath();
  const tick = endpointPublishCycle({ ...config, relayUrl: "wss://mac.example" }, undefined,
    async () => {}, () => false);
  assert.equal(await tick(0), true);
  assert.equal(await tick(30_000), false);
  assert.equal(await tick(300_000), true);
});
