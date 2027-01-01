import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPair } from "../../../crypto";
import { RelayClient } from "../../../relay-client";

function pairing(relayUrl: string) {
  const pair = generateKeyPair();
  return { relayUrl, role: "machine" as const, deviceName: "fixture", room: "ab".repeat(16),
    senderId: "fixture", myPublicKey: pair.publicKey, mySecretKey: pair.secretKey,
    peerPublicKey: generateKeyPair().publicKey };
}

test("a hosted directory address never starts a socket, admission request, retry or restart", async t => {
  let admissions = 0, restarts = 0;
  for (const address of ["wss://relay.granttap.com", "ws://RELAY.GRANTTAP.COM./ws",
    "http://relay.granttap.com:8080", "https://relay.granttap.com:8443/ws",
    "wss://relay.granttap.com.:7443", "ws://relay.granttap.com"]) {
    const client = new RelayClient(pairing(address), { autoReconnect: true, minReconnectMs: 1, maxReconnectMs: 2,
      upgradeHeaders: async () => { admissions++; throw new Error("unexpected admission request"); } });
    t.after(() => client.close());
    client.onLinkStuck(() => { restarts++; });
    for (let i = 0; i < 7; ++i) await assert.rejects(client.connect(), /reachable direct address/);
    assert.equal(client.isConnected, false);
  }
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(admissions, 0);
  assert.equal(restarts, 0);
});

test("private endpoints still reach their own authentication step", async t => {
  for (const url of ["wss://relay.granttap.com.example", "wss://own.example", "ws://127.0.0.1:3202"]) {
    const config = { ...pairing(url), directoryUrl: "wss://relay.granttap.com" };
    const client = new RelayClient(config, {
      upgradeHeaders: async () => { throw new Error("private test authentication"); } });
    t.after(() => client.close());
    await assert.rejects(client.connect(), /private test authentication/);
  }
});
