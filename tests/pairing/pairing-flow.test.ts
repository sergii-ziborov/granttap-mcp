import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { machineConfigPath, phonePairingPath } from "../../apps/bridge/src/config";
import { applyPairingJoin, createOneTimePairing, reusablePairing } from "../../apps/bridge/src/pairing";
import { PairingJoin } from "../../packages/protocol/messages/pairing-join";
import { createGrantTapServer, resetRelay } from "../../apps/mcp/src/http/create-server";
import { connectInMemory, textResult } from "../support/mcp-client";

async function pairingRelay(status = 201): Promise<{
  url: string; body: () => string; close: () => Promise<void>;
}> {
  let body = "";
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      body = Buffer.concat(chunks).toString("utf8");
      response.statusCode = status;
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  return {
    url: `ws://127.0.0.1:${address.port}`,
    body: () => body,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("one-time pairing persists only after relay acceptance and can be reused", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-pairing-flow-"));
  const relay = await pairingRelay();
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(async () => {
    delete process.env.GRANTTAP_CONFIG_DIR;
    await relay.close();
  });
  const pairing = await createOneTimePairing(relay.url, { installHooks: false });
  assert.equal(pairing.cursor, null);
  assert.equal(pairing.claude, null);
  assert.equal(pairing.codex, null);
  assert.equal(pairing.monitor, null);
  assert.deepEqual(pairing.account, { state: "skipped", grant: false }, "an own relay needs no GrantTap account");
  assert.match(pairing.manualToken, /^[a-f0-9]{32}\.[A-Za-z0-9_-]{43}$/);
  assert.match(pairing.qrPayload, /^granttap:\/\/pair-v2\?/);
  assert.doesNotThrow(() => JSON.parse(relay.body()));
  assert.equal(relay.body().includes(pairing.phoneCfg.mySecretKey), false);
  assert.equal(reusablePairing()?.room, pairing.machineCfg.room);
  const reparked = await createOneTimePairing(relay.url, { installHooks: false });
  assert.equal(reparked.machineCfg.room, pairing.machineCfg.room);
  assert.equal(reparked.mailboxId === pairing.mailboxId, false);
  const replaced = await createOneTimePairing(relay.url, { installHooks: false, replace: true });
  assert.notEqual(replaced.machineCfg.room, pairing.machineCfg.room);
  assert.equal(reusablePairing(true), null);

  const originalPhone = await readFile(phonePairingPath(), "utf8");
  await writeFile(phonePairingPath(), JSON.stringify({ ...pairing.phoneCfg, room: "wrong-room" }));
  assert.equal(reusablePairing(), null);
  await writeFile(phonePairingPath(), originalPhone);
  await writeFile(machineConfigPath(), "not-json");
  assert.equal(reusablePairing(), null);
});

test("adding a controller phone keeps the room and gives it a distinct encryption identity", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-controller-phone-"));
  const relay = await pairingRelay();
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(async () => {
    delete process.env.GRANTTAP_CONFIG_DIR;
    await relay.close();
  });
  const first = await createOneTimePairing(relay.url, { installHooks: false });
  const second = await createOneTimePairing(relay.url, {
    installHooks: false, addController: true,
  });
  assert.equal(second.machineCfg.room, first.machineCfg.room);
  assert.equal(second.machineCfg.myPublicKey, first.machineCfg.myPublicKey);
  assert.notEqual(second.phoneCfg.myPublicKey, first.phoneCfg.myPublicKey);
  assert.notEqual(second.phoneCfg.senderId, first.phoneCfg.senderId);
  assert.equal(second.phoneCfg.peerPublicKey, first.machineCfg.myPublicKey);
  const machine = JSON.parse(await readFile(machineConfigPath(), "utf8"));
  assert.equal(machine.peerPublicKey, first.phoneCfg.myPublicKey);
  assert.deepEqual(machine.extraPeerPublicKeys, [second.phoneCfg.myPublicKey]);
  const savedFirst = JSON.parse(await readFile(phonePairingPath(), "utf8"));
  assert.equal(savedFirst.myPublicKey, first.phoneCfg.myPublicKey);
});

test("a broken phone half does not mint a different room", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-pairing-keep-room-"));
  const relay = await pairingRelay();
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(async () => {
    delete process.env.GRANTTAP_CONFIG_DIR;
    await relay.close();
  });
  const pairing = await createOneTimePairing(relay.url, { installHooks: false });
  const original = await readFile(machineConfigPath(), "utf8");
  await unlink(phonePairingPath());
  await assert.rejects(
    createOneTimePairing(relay.url, { installHooks: false }),
    /already has a pairing room/,
  );
  assert.equal(await readFile(machineConfigPath(), "utf8"), original);
  assert.equal(JSON.parse(original).room, pairing.machineCfg.room);
});

test("unpaired computers mint distinct candidate rooms until the same iPhone unifies them", async (t) => {
  const firstRoot = await mkdtemp(join(tmpdir(), "granttap-pairing-a-"));
  const secondRoot = await mkdtemp(join(tmpdir(), "granttap-pairing-b-"));
  const relay = await pairingRelay();
  t.after(async () => {
    delete process.env.GRANTTAP_CONFIG_DIR;
    await relay.close();
  });
  process.env.GRANTTAP_CONFIG_DIR = firstRoot;
  const first = await createOneTimePairing(relay.url, { installHooks: false });
  process.env.GRANTTAP_CONFIG_DIR = secondRoot;
  const second = await createOneTimePairing(relay.url, { installHooks: false });
  // No device has claimed either join yet, so the candidates differ.
  assert.notEqual(first.machineCfg.room, second.machineCfg.room);
  assert.notEqual(first.machineCfg.senderId, second.machineCfg.senderId);

  process.env.GRANTTAP_CONFIG_DIR = secondRoot;
  const adoptedJoin = applyPairingJoin({
    type: "pairing.join",
    room: first.phoneCfg.room,
    relayUrl: first.phoneCfg.relayUrl,
    phonePublicKey: first.phoneCfg.myPublicKey,
    phoneCfg: {
      ...first.phoneCfg,
      role: "phone" as const,
      extraPeerPublicKeys: [second.machineCfg.myPublicKey],
    },
    createdAt: Date.now(),
  });
  assert.equal(adoptedJoin, "adopted");
  const adopted = JSON.parse(await readFile(machineConfigPath(), "utf8")) as {
    room: string; senderId: string; myPublicKey: string; peerPublicKey: string;
  };
  assert.equal(adopted.room, first.machineCfg.room);
  assert.equal(adopted.senderId, second.machineCfg.senderId);
  assert.equal(adopted.myPublicKey, second.machineCfg.myPublicKey);
  assert.equal(adopted.peerPublicKey, first.phoneCfg.myPublicKey);
  const adoptedPhone = JSON.parse(await readFile(phonePairingPath(), "utf8")) as {
    peerPublicKey: string;
  };
  assert.equal(adoptedPhone.peerPublicKey, second.machineCfg.myPublicKey);
  assert.equal(applyPairingJoin({
    type: "pairing.join",
    room: first.phoneCfg.room,
    relayUrl: first.phoneCfg.relayUrl,
    phonePublicKey: first.phoneCfg.myPublicKey,
    phoneCfg: { ...first.phoneCfg, role: "phone" as const },
    createdAt: Date.now(),
  }), "already");
  assert.equal(PairingJoin.parse({
    type: "pairing.join",
    room: first.phoneCfg.room,
    relayUrl: first.phoneCfg.relayUrl,
    phonePublicKey: first.phoneCfg.myPublicKey,
    phoneCfg: { ...first.phoneCfg, role: "phone" as const, pushAuth: "" },
    createdAt: Date.now(),
  }).type, "pairing.join");
  assert.equal(PairingJoin.parse({
    type: "pairing.join",
    room: first.phoneCfg.room,
    relayUrl: first.phoneCfg.relayUrl,
    phonePublicKey: first.phoneCfg.myPublicKey,
    phoneCfg: { ...first.phoneCfg, role: "phone" as const, pushAuth: null },
    createdAt: Date.now(),
  }).phoneCfg.pushAuth, undefined);
});

test("an added controller cannot replace the primary phone or move a shared room", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-controller-join-"));
  const relay = await pairingRelay();
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(async () => { delete process.env.GRANTTAP_CONFIG_DIR; await relay.close(); });
  const primary = await createOneTimePairing(relay.url, { installHooks: false });
  const added = await createOneTimePairing(relay.url, { installHooks: false, addController: true });
  const before = await readFile(machineConfigPath(), "utf8");
  assert.equal(applyPairingJoin({ type: "pairing.join", room: added.phoneCfg.room,
    relayUrl: added.phoneCfg.relayUrl, phonePublicKey: added.phoneCfg.myPublicKey,
    phoneCfg: { ...added.phoneCfg, role: "phone" as const }, createdAt: Date.now() }), "already");
  assert.equal(await readFile(machineConfigPath(), "utf8"), before);
  assert.equal(applyPairingJoin({ type: "pairing.join", room: "other-room",
    relayUrl: primary.phoneCfg.relayUrl, phonePublicKey: added.phoneCfg.myPublicKey,
    phoneCfg: { ...added.phoneCfg, role: "phone" as const, room: "other-room" }, createdAt: Date.now() }), "rejected");
  assert.equal(await readFile(machineConfigPath(), "utf8"), before);
  assert.equal(applyPairingJoin({ type: "pairing.join", room: primary.phoneCfg.room,
    relayUrl: "ftp://invalid.example", phonePublicKey: primary.phoneCfg.myPublicKey,
    phoneCfg: { ...primary.phoneCfg, role: "phone" as const }, createdAt: Date.now() }), "rejected");
  assert.equal(await readFile(machineConfigPath(), "utf8"), before);
  await writeFile(machineConfigPath(), "not-json");
  assert.equal(applyPairingJoin({ type: "pairing.join", room: primary.phoneCfg.room,
    relayUrl: primary.phoneCfg.relayUrl, phonePublicKey: primary.phoneCfg.myPublicKey,
    phoneCfg: { ...primary.phoneCfg, role: "phone" as const }, createdAt: Date.now() }), "rejected");
});

test("pairing failures do not persist a replacement", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-pairing-failure-"));
  const rejected = await pairingRelay(503);
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(async () => {
    delete process.env.GRANTTAP_CONFIG_DIR;
    await rejected.close();
  });
  await assert.rejects(
    createOneTimePairing(rejected.url, { installHooks: false }),
    /rejected pairing with HTTP 503/,
  );
  assert.equal(reusablePairing(), null);
  await assert.rejects(
    createOneTimePairing("ws://127.0.0.1:1", { installHooks: false }),
    /relay is unavailable/,
  );
});

test("connect MCP returns a one-time QR and then reuses the pairing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-connect-tool-"));
  const relay = await pairingRelay();
  process.env.GRANTTAP_CONFIG_DIR = root;
  process.env.GRANTTAP_TEST_RELAY_URL = relay.url;
  resetRelay();
  t.after(async () => {
    resetRelay();
    delete process.env.GRANTTAP_CONFIG_DIR;
    delete process.env.GRANTTAP_TEST_RELAY_URL;
    await relay.close();
  });
  const client = await connectInMemory(createGrantTapServer());
  t.after(() => client.close());
  const first = await client.callTool({ name: "connect", arguments: {} });
  assert.equal(first.isError, undefined);
  assert.match(textResult(first), /GrantTap card/i);
  assert.equal((first.content as Array<{ type: string }>).some((item) => item.type === "image"), false);
  assert.match(((first._meta as { granttap?: { qrDataUrl?: string } }).granttap?.qrDataUrl ?? ""), /^data:image\/png;base64,/);
  const reused = await client.callTool({ name: "connect", arguments: {} });
  assert.equal(reused.isError, undefined);
  assert.match(textResult(reused), /GrantTap card/i);
  assert.equal((reused.content as Array<{ type: string }>).some((item) => item.type === "image"), false);
  assert.equal((reused.structuredContent as { status: string }).status, "pairing");
  assert.deepEqual(reused._meta, first._meta);
  const original = await readFile(machineConfigPath(), "utf8");
  await unlink(phonePairingPath());
  // A new MCP process has no pending QR, but must preserve the valid machine identity.
  const reopened = await connectInMemory(createGrantTapServer());
  t.after(() => reopened.close());
  const saved = await reopened.callTool({ name: "connect", arguments: {} });
  assert.equal((saved.structuredContent as { status: string }).status, "paired");
  assert.match(textResult(saved), /pairing room/i);
  assert.equal(await readFile(machineConfigPath(), "utf8"), original);
  const rejected = await pairingRelay(503);
  t.after(() => rejected.close());
  process.env.GRANTTAP_TEST_RELAY_URL = rejected.url;
  const failure = await reopened.callTool({ name: "reconnect", arguments: { confirmed: true } });
  assert.equal(failure.isError, true);
  assert.equal(await readFile(machineConfigPath(), "utf8"), original);
});
