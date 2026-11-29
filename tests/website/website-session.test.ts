import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AddressInfo } from "node:net";
import type { AuthorizationParams } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Response } from "express";
import { createPairing, machineConfigPath, phonePairingPath, saveConfig } from "../../apps/bridge/src/config";
import { GrantTapOAuthProvider } from "../../apps/mcp/src/oauth-provider";
import { listenConsentSite } from "./consent-site";
import { loadAccountLink, saveAccountLink } from "../../apps/bridge/src/account-recovery/link";
import {
  acceptAccountLink,
  type ConnectRow,
  phoneScanApproves,
  publishConnectError,
  publishConnectRequest,
  publishConnectRequestRetry,
  readConnectRequest,
  resetConnectWatchers,
  watchConnectDecision,
  websiteOrigin,
} from "../../apps/mcp/src/oauth/consent/website-session";

test("website origin stays off under node:test unless explicitly set", () => {
  const previous = process.env.GRANTTAP_WEBSITE_ORIGIN;
  const skip = process.env.GRANTTAP_SKIP_WEBSITE;
  delete process.env.GRANTTAP_WEBSITE_ORIGIN;
  delete process.env.GRANTTAP_SKIP_WEBSITE;
  assert.equal(websiteOrigin(), undefined);
  process.env.GRANTTAP_WEBSITE_ORIGIN = "https://granttap.com/";
  assert.equal(websiteOrigin(), "https://granttap.com");
  process.env.GRANTTAP_WEBSITE_ORIGIN = "";
  assert.equal(websiteOrigin(), undefined);
  if (previous == null) delete process.env.GRANTTAP_WEBSITE_ORIGIN;
  else process.env.GRANTTAP_WEBSITE_ORIGIN = previous;
  if (skip == null) delete process.env.GRANTTAP_SKIP_WEBSITE;
  else process.env.GRANTTAP_SKIP_WEBSITE = skip;
});

test("helper publishes consent to the website and writes the Cursor redirect there", async (t) => {
  const site = await listenConsentSite();
  const root = await mkdtemp(join(tmpdir(), "granttap-website-session-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  process.env.GRANTTAP_WEBSITE_ORIGIN = site.origin;
  t.after(async () => {
    resetConnectWatchers();
    await site.close();
    delete process.env.GRANTTAP_CONFIG_DIR;
    delete process.env.GRANTTAP_WEBSITE_ORIGIN;
  });
  const pairing = createPairing("wss://relay.example.test");
  saveConfig(machineConfigPath(), pairing.machineCfg);
  saveConfig(phonePairingPath(), pairing.phoneCfg);

  const snapshot = {
    clientName: "Cursor",
    computerName: "mac.local",
    paired: true,
    roomPrefix: "abcd1234",
    phones: [{ name: "iPhone", status: "paired" as const, lastSeenAt: null }],
    providers: [{ id: "cursor" as const, installed: true, ready: true }],
    relayStatus: "online" as const,
    mesh: { present: false, thisComputer: "mac.local", computers: ["mac.local"], openTasks: 0 },
  };
  await publishConnectRequest(site.origin, "11111111-1111-4111-8111-111111111111", snapshot);
  const published = await readConnectRequest(site.origin, "11111111-1111-4111-8111-111111111111");
  assert.equal(published?.clientName, "Cursor");
  assert.equal(published?.paired, true);

  const provider = new GrantTapOAuthProvider("http://127.0.0.1:17342/mcp");
  const client = {
    client_id: "cursor-client",
    client_name: "Cursor",
    redirect_uris: ["http://127.0.0.1:49123/callback"],
  } as OAuthClientInformationFull;
  const params = {
    redirectUri: client.redirect_uris[0]!,
    codeChallenge: "A".repeat(43),
    scopes: ["mcp:tools"],
    state: "s",
    resource: new URL("http://127.0.0.1:17342/mcp"),
  } as AuthorizationParams;
  const pendingId = provider.createPending(client, params);
  site.store.set(pendingId, { ...snapshot, decision: "approve" });
  watchConnectDecision(site.origin, pendingId, snapshot, (approve) =>
    provider.completeConsent(pendingId, approve));
  const started = Date.now();
  while (Date.now() - started < 4_000) {
    const row = site.store.get(pendingId);
    if (typeof row?.redirectUrl === "string") {
      const redirect = new URL(row.redirectUrl);
      assert.equal(redirect.hostname, "127.0.0.1");
      assert.ok(redirect.searchParams.get("code"));
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail("website never received the Cursor redirect");
});

test("a leftover seen phone does not skip /connect", async (t) => {
  const site = await listenConsentSite();
  process.env.GRANTTAP_WEBSITE_ORIGIN = site.origin;
  t.after(async () => {
    resetConnectWatchers();
    await site.close();
    delete process.env.GRANTTAP_WEBSITE_ORIGIN;
  });
  const pendingId = "22222222-2222-4222-8222-222222222222";
  watchConnectDecision(site.origin, pendingId, {
    clientName: "Cursor",
    computerName: "mac.local",
    paired: true,
    roomPrefix: "abcd1234",
    phones: [{ name: "iPhone", status: "seen", lastSeenAt: Date.now() }],
    providers: [],
    relayStatus: "online",
    mesh: { present: true, thisComputer: "mac.local", computers: ["mac.local"], openTasks: 1 },
  }, () => ({ redirectUrl: "http://127.0.0.1:9/callback?code=x" }), { pollMs: 50 });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(site.store.get(pendingId)?.redirectUrl, undefined);
});

test("website passkey decision reaches local OAuth as passkey consent", async (t) => {
  const site = await listenConsentSite();
  const root = await mkdtemp(join(tmpdir(), "granttap-passkey-link-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(async () => { resetConnectWatchers(); await site.close();
    delete process.env.GRANTTAP_CONFIG_DIR; await rm(root, { recursive: true, force: true }); });
  const pendingId = "76666666-6666-4666-8666-666666666666";
  site.store.set(pendingId, { decision: "passkey",
    accountId: "11111111-1111-4111-8111-111111111111",
    machineId: "22222222-2222-4222-8222-222222222222",
    machineToken: "A".repeat(43) });
  const seen: Array<{ approved: boolean; method: string }> = [];
  watchConnectDecision(site.origin, pendingId, {
    clientName: "Codex", computerName: "Mac", paired: false,
    roomPrefix: "", phones: [], providers: [], relayStatus: "unknown",
    mesh: { present: false, thisComputer: "Mac", computers: ["Mac"], openTasks: 0 },
  }, (approved, method) => {
    seen.push({ approved, method });
    return { redirectUrl: "http://127.0.0.1:9/callback?code=fresh" };
  }, { pollMs: 50 });
  const started = Date.now();
  while (Date.now() - started < 2_000 && seen.length === 0) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.deepEqual(seen, [{ approved: true, method: "passkey" }]);
});

test("a passkey row without a token is accepted only for this machine once its identity names the row's account", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-passkey-merge-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.mock.method(process.stderr, "write", () => true);
  t.after(async () => { delete process.env.GRANTTAP_CONFIG_DIR; await rm(root, { recursive: true, force: true }); });
  const [automaticId, accountId, machineId] = ["11111111-1111-4111-8111-111111111111",
    "33333333-3333-4333-8333-333333333333", "22222222-2222-4222-8222-222222222222"];
  const saved = { accountId: automaticId, machineId, machineToken: "A".repeat(43), automatic: true };
  saveAccountLink(saved);
  const row = { decision: "passkey" as const, accountId, machineId } as ConnectRow;
  const identity = (owner: string): typeof fetch => async (_input, init) => {
    assert.equal((init?.headers as Record<string, string>).authorization, `Bearer ${saved.machineToken}`);
    return Response.json({ accountId: owner, machineId, automatic: false });
  };
  await assert.rejects(acceptAccountLink(row, "https://granttap.com", identity(automaticId)), /not signed in to that account/);
  await assert.rejects(acceptAccountLink({ ...row, machineId: "44444444-4444-4444-8444-444444444444" },
    "https://granttap.com", identity(accountId)), /not signed in to that account/);
  // The page merged this computer's automatic account into the passkey's: the token and machine stay.
  await acceptAccountLink(row, "https://granttap.com", identity(accountId));
  assert.deepEqual(loadAccountLink(), { ...saved, accountId, automatic: false });
  // A row with a token is a new registration and is saved as it is.
  await acceptAccountLink({ ...row, machineToken: "B".repeat(43) }, "https://granttap.com", identity(accountId));
  assert.deepEqual(loadAccountLink(), { accountId, machineId, machineToken: "B".repeat(43) });
});

test("a paired Mac still opens /connect so Reconnect stays available", async (t) => {
  const site = await listenConsentSite();
  const root = await mkdtemp(join(tmpdir(), "granttap-already-paired-oauth-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  process.env.GRANTTAP_WEBSITE_ORIGIN = site.origin;
  t.after(async () => {
    resetConnectWatchers();
    await site.close();
    delete process.env.GRANTTAP_CONFIG_DIR;
    delete process.env.GRANTTAP_WEBSITE_ORIGIN;
  });
  const pairing = createPairing("wss://relay.example.test");
  saveConfig(machineConfigPath(), pairing.machineCfg);
  saveConfig(phonePairingPath(), pairing.phoneCfg);
  const provider = new GrantTapOAuthProvider("http://127.0.0.1:17342/mcp");
  let location = "";
  const response = {
    set: () => response,
    redirect: (_status: number, target: string) => { location = target; },
  } as unknown as Response;
  const started = Date.now();
  await provider.authorize({
    client_id: "cursor-client",
    client_name: "Cursor",
    redirect_uris: ["http://127.0.0.1:49123/callback"],
  } as OAuthClientInformationFull, {
    redirectUri: "http://127.0.0.1:49123/callback",
    codeChallenge: "A".repeat(43),
    scopes: ["mcp:tools"],
    state: "s",
    resource: new URL("http://127.0.0.1:17342/mcp"),
  } as AuthorizationParams, response);
  assert.ok(Date.now() - started < 800, "authorize must not wait on the website");
  const website = new URL(location);
  assert.equal(website.pathname, "/connect");
  const pendingId = new URLSearchParams(website.hash.slice(1)).get("request");
  assert.ok(pendingId);
  const approved = provider.completeConsent(pendingId, true);
  const callback = new URL(approved.redirectUrl);
  assert.equal(callback.hostname, "127.0.0.1");
  assert.equal(callback.pathname, "/callback");
  assert.ok(callback.searchParams.get("code"));
});

test("a hung website does not leave /authorize blank", async (t) => {
  const hung = await new Promise<{ origin: string; close: () => Promise<void> }>((resolve) => {
    const server = createServer(() => { /* never answer */ });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
  const root = await mkdtemp(join(tmpdir(), "granttap-hung-website-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  process.env.GRANTTAP_WEBSITE_ORIGIN = hung.origin;
  t.after(async () => {
    resetConnectWatchers();
    await hung.close();
    delete process.env.GRANTTAP_CONFIG_DIR;
    delete process.env.GRANTTAP_WEBSITE_ORIGIN;
  });
  const pairing = createPairing("wss://relay.example.test");
  saveConfig(machineConfigPath(), pairing.machineCfg);
  saveConfig(phonePairingPath(), pairing.phoneCfg);
  const provider = new GrantTapOAuthProvider("http://127.0.0.1:17342/mcp");
  let location = "";
  const response = {
    set: () => response,
    redirect: (_status: number, target: string) => { location = target; },
  } as unknown as Response;
  const started = Date.now();
  await provider.authorize({
    client_id: "c", client_name: "Cursor", redirect_uris: ["http://127.0.0.1:9/callback"],
  } as OAuthClientInformationFull, {
    redirectUri: "http://127.0.0.1:9/callback",
    codeChallenge: "A".repeat(43),
    scopes: ["mcp:tools"],
    resource: new URL("http://127.0.0.1:17342/mcp"),
  } as AuthorizationParams, response);
  assert.ok(Date.now() - started < 800);
  assert.equal(new URL(location).pathname, "/connect");
});

test("a failed coding-app callback is written as an error on the website", async (t) => {
  const site = await listenConsentSite();
  process.env.GRANTTAP_WEBSITE_ORIGIN = site.origin;
  t.after(async () => {
    resetConnectWatchers();
    await site.close();
    delete process.env.GRANTTAP_WEBSITE_ORIGIN;
  });
  const pendingId = "33333333-3333-4333-8333-333333333333";
  site.store.set(pendingId, { decision: "approve" });
  watchConnectDecision(site.origin, pendingId, {
    clientName: "Cursor",
    computerName: "mac.local",
    paired: true,
    roomPrefix: "abcd1234",
    phones: [{ name: "iPhone", status: "paired", lastSeenAt: null }],
    providers: [],
    relayStatus: "online",
    mesh: { present: false, thisComputer: "mac.local", computers: ["mac.local"], openTasks: 0 },
  }, () => {
    throw new Error("callback failed");
  });
  const started = Date.now();
  while (Date.now() - started < 4_000) {
    if (site.store.get(pendingId)?.error === "callback failed") return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail("website never received the callback error");
});

test("publishConnectRequestRetry gives up on a dead origin", async () => {
  const ok = await publishConnectRequestRetry(
    "http://127.0.0.1:1",
    "44444444-4444-4444-8444-444444444444",
    {
      clientName: "Cursor",
      computerName: "mac.local",
      paired: false,
      roomPrefix: "",
      phones: [],
      providers: [],
      relayStatus: "unknown",
      mesh: { present: false, thisComputer: "mac.local", computers: ["mac.local"], openTasks: 0 },
    },
    2,
  );
  assert.equal(ok, false);
});

test("readConnectRequest rejects a website 500", async (t) => {
  const server = createServer((_req, res) => {
    res.writeHead(500);
    res.end();
  });
  const origin = await new Promise<string>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${port}`);
    });
  });
  t.after(() => new Promise<void>((done) => server.close(() => done())));
  await assert.rejects(
    readConnectRequest(origin, "55555555-5555-4555-8555-555555555555"),
    /request read failed \(500\)/,
  );
  await publishConnectError(origin, "55555555-5555-4555-8555-555555555555", "x".repeat(400));
});

test("only a seen phone counts as the QR-scan Approve", () => {
  assert.equal(phoneScanApproves({
    clientName: "Cursor",
    computerName: "mac.local",
    paired: true,
    roomPrefix: "abcd1234",
    phones: [{ name: "iPhone", status: "paired", lastSeenAt: null }],
    providers: [],
    relayStatus: "online",
    mesh: { present: false, thisComputer: "mac.local", computers: ["mac.local"], openTasks: 0 },
  }), false);
  assert.equal(phoneScanApproves({
    clientName: "Cursor",
    computerName: "mac.local",
    paired: true,
    roomPrefix: "abcd1234",
    phones: [{ name: "iPhone", status: "seen", lastSeenAt: Date.now() }],
    providers: [],
    relayStatus: "online",
    mesh: { present: false, thisComputer: "mac.local", computers: ["mac.local"], openTasks: 0 },
  }), true);
});

test("authorize redirect names only the website request id", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-website-redirect-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  process.env.GRANTTAP_WEBSITE_ORIGIN = "";
  t.after(() => {
    delete process.env.GRANTTAP_CONFIG_DIR;
    delete process.env.GRANTTAP_WEBSITE_ORIGIN;
  });
  const provider = new GrantTapOAuthProvider("http://127.0.0.1:17342/mcp");
  let location = "";
  const response = {
    set: () => response,
    redirect: (_status: number, target: string) => { location = target; },
  } as unknown as Response;
  await provider.authorize({
    client_id: "c", client_name: "Cursor", redirect_uris: ["http://127.0.0.1:9/callback"],
  } as OAuthClientInformationFull, {
    redirectUri: "http://127.0.0.1:9/callback",
    codeChallenge: "A".repeat(43),
    scopes: ["mcp:tools"],
    resource: new URL("http://127.0.0.1:17342/mcp"),
  } as AuthorizationParams, response);
  const website = new URL(location);
  assert.equal(website.origin, "https://granttap.com");
  assert.equal(website.pathname, "/connect");
  assert.match(website.hash, /request=/);
  assert.doesNotMatch(website.hash, /port=/);
});
