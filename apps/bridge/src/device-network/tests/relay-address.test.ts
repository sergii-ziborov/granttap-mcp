import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createPairing, loadConfig, machineConfigPath, phonePairingPath, saveConfig } from "../../config";
import { applyNetworkRoute, readNetworkSettings, writeNetworkSettings } from "../settings";
import {
  chooseGrantTapRelay, chooseOwnRelay, currentRelay, effectiveRelayUrl, relayAddressFrom,
} from "../relay-address";

const MANAGED = "wss://relay.granttap.com";
const healthy = (seen: string[] = []) => (async (url: string | URL | Request) => {
  seen.push(String(url));
  return Response.json({ ok: true });
}) as typeof fetch;

function computer(t: TestContext, relayUrl?: string): void {
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = mkdtempSync(join(tmpdir(), "granttap-relay-address-"));
  t.after(() => {
    if (previous === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = previous;
  });
  if (!relayUrl) return;
  const { machineCfg, phoneCfg } = createPairing(relayUrl);
  saveConfig(machineConfigPath(), machineCfg);
  saveConfig(phonePairingPath(), phoneCfg);
}

test("a paired computer moves to its own relay and back with the same room and keys", async t => {
  computer(t, MANAGED);
  const pairing = readFileSync(machineConfigPath(), "utf8");
  assert.deepEqual(currentRelay(), { kind: "granttap", address: MANAGED });
  const asked: string[] = [];
  assert.deepEqual(await chooseOwnRelay("relay.example.com", healthy(asked)),
    { kind: "own", address: "wss://relay.example.com" });
  assert.deepEqual(asked, ["https://relay.example.com/health"]);
  const routed = applyNetworkRoute(loadConfig(machineConfigPath()));
  assert.equal(routed.relayUrl, "wss://relay.example.com");
  assert.equal(routed.directoryUrl, undefined, "GrantTap's directory is not used either");
  assert.equal(effectiveRelayUrl(loadConfig(machineConfigPath())), "wss://relay.example.com");
  assert.deepEqual(chooseGrantTapRelay(), { kind: "granttap", address: MANAGED });
  assert.equal(readFileSync(machineConfigPath(), "utf8"), pairing);
});

test("an address where no relay answers changes nothing", async t => {
  computer(t, MANAGED);
  const refusals: Array<typeof fetch> = [
    (async () => { throw new Error("refused"); }) as typeof fetch,
    (async () => new Response("{}", { status: 502 })) as typeof fetch,
    (async () => new Response("<html>a website</html>")) as typeof fetch,
    (async () => Response.json({ status: "fine" })) as typeof fetch,
  ];
  for (const request of refusals) {
    await assert.rejects(chooseOwnRelay("wss://relay.example.com", request), /No GrantTap relay answered/);
  }
  assert.equal(readNetworkSettings().mode, "managed");
  assert.equal(currentRelay().kind, "granttap");
});

test("default also returns a pairing first made with connect --relay", t => {
  computer(t, "wss://relay.example.com");
  assert.deepEqual(currentRelay(), { kind: "own", address: "wss://relay.example.com" });
  assert.equal(chooseGrantTapRelay().kind, "granttap");
  assert.equal(loadConfig(machineConfigPath()).relayUrl, MANAGED);
  assert.equal(loadConfig(phonePairingPath()).relayUrl, MANAGED);
});

test("a computer without a pairing remembers its relay for the first QR", async t => {
  computer(t);
  assert.deepEqual(currentRelay(), { kind: "granttap", address: MANAGED });
  await chooseOwnRelay("https://relay.example.com/", healthy());
  assert.deepEqual(currentRelay(), { kind: "own", address: "wss://relay.example.com" });
});

test("a computer serving its phones itself says so and names the relay that keeps its address", t => {
  computer(t, MANAGED);
  writeNetworkSettings({ mode: "directLocal", endpoint: "", port: 3201 });
  assert.deepEqual(currentRelay(), { kind: "direct", address: MANAGED });
  assert.equal(effectiveRelayUrl(loadConfig(machineConfigPath())), MANAGED);
});

test("typed addresses become one origin over TLS, or are refused", () => {
  for (const typed of ["relay.example.com", " https://relay.example.com ", "wss://relay.example.com/"]) {
    assert.equal(relayAddressFrom(typed), "wss://relay.example.com");
  }
  assert.equal(relayAddressFrom("relay.example.com:8443"), "wss://relay.example.com:8443");
  for (const typed of ["", "http://relay.example.com", "ws://relay.example.com", "wss://me:pw@relay.example.com",
    "wss://relay.example.com?room=1", "wss://relay.example.com/#x"]) {
    assert.throws(() => relayAddressFrom(typed), /Enter your relay as/, typed);
  }
  assert.throws(() => relayAddressFrom("wss://example.com/relay"), /has no path/);
});
