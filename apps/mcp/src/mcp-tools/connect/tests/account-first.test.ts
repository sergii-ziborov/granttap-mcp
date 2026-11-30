import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createGrantTapServer } from "../../../http/create-server";
import { connectInMemory, textResult } from "../../../../../../tests/support/mcp-client";
import { createPairing, machineConfigPath, phonePairingPath, saveConfig } from "../../../../../bridge/src/config";
import { loadAccountLink, saveAccountLink } from "../../../../../bridge/src/account-recovery/link";
import {
  recordAccountCheck, resetAccountCheckFailures, resetIdentityReports,
} from "../../../../../bridge/src/account-link-state";
import { RelayClient } from "../../../../../../packages/core/relay-client";
import { resetConnectWatchers } from "../../../oauth/consent/website-session";
import { resetRelay } from "../relay";
import { resetPasskeyAccountLink } from "../../../connection-center/passkey";
import { AccountPollLease } from "../../../../../bridge/src/account-recovery/lease";
import { desktopStatusSnapshot } from "../../../status/desktop-status";
import { ConnectionState } from "../../../connection-center/state";
import { connectionResult } from "../account-first";

const PAGE = /^https:\/\/granttap\.com\/connect#request=[0-9a-f-]{36}$/;
const MANAGED = "wss://relay.granttap.com";
const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const AUTOMATIC = { accountId: "33333333-3333-4333-8333-333333333333", machineId: "44444444-4444-4444-8444-444444444444",
  machineToken: "B".repeat(43), automatic: true };
const ENV = ["GRANTTAP_CONFIG_DIR", "GRANTTAP_WEBSITE_ORIGIN", "GRANTTAP_SKIP_HOOKS", "GRANTTAP_TEST_RELAY_URL",
  "CLAUDE_CODE_SESSION_ID"] as const;

/**
 * A private computer whose account site and relay answer from a fake fetch; nothing leaves the process. On
 * GrantTap's relay (`managed`) the relay socket itself never opens: only the mailbox and the account service answer.
 */
function computer(t: TestContext, site: { publish?: number; managed?: boolean; automatic?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "granttap-account-first-"));
  const relayUrl = site.managed ? MANAGED : "ws://127.0.0.1:9";
  const previous = ENV.map(key => process.env[key]);
  const previousFetch = globalThis.fetch;
  Object.assign(process.env, { GRANTTAP_CONFIG_DIR: root, GRANTTAP_WEBSITE_ORIGIN: "https://granttap.com",
    GRANTTAP_SKIP_HOOKS: "1", GRANTTAP_TEST_RELAY_URL: relayUrl });
  delete process.env.CLAUDE_CODE_SESSION_ID;
  resetAccountCheckFailures();
  resetIdentityReports();
  t.mock.method(process.stderr, "write", () => true);
  if (site.managed) t.mock.method(RelayClient.prototype, "connect", async () => { throw new Error("no relay socket in tests"); });
  const asked: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input), method = init?.method ?? "GET";
    asked.push(`${method} ${url.replace(/[0-9a-f-]{32,36}/g, "<id>")}`);
    if (url.includes("/api/connect/requests/") && method === "PUT") return new Response(null, { status: site.publish ?? 200 });
    if (url.endsWith("/api/account/machines/automatic")) {
      return site.automatic ? new Response(null, { status: site.automatic }) : Response.json(AUTOMATIC, { status: 201 });
    }
    if (url.endsWith("/api/account/machine/pairing-grants")) {
      return Response.json({ grant: "G".repeat(43), expiresAt: Date.now() + 15 * 60_000 }, { status: 201 });
    }
    if (/^(?:https:\/\/relay\.granttap\.com|http:\/\/127\.0\.0\.1:9)\/pair\//.test(url)) return new Response(null, { status: 201 });
    return new Response(null, { status: 404 });
  };
  t.after(() => {
    resetConnectWatchers(); resetPasskeyAccountLink(); resetRelay();
    globalThis.fetch = previousFetch;
    ENV.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; });
    rmSync(root, { recursive: true, force: true });
  });
  const account = () => asked.filter(line => line.includes("/api/account/"));
  const qrs = () => asked.filter(line => line.includes("/pair/")).length;
  return { root, asked, account, qrs, relayUrl };
}

const signIn = () => saveAccountLink({ accountId: ACCOUNT,
  machineId: "22222222-2222-4222-8222-222222222222", machineToken: "A".repeat(43) });

/** A computer paired before (both halves parked), on `relayUrl`. */
function paired(relayUrl: string): void {
  const pairing = createPairing(relayUrl);
  saveConfig(machineConfigPath(), pairing.machineCfg);
  saveConfig(phonePairingPath(), pairing.phoneCfg);
}

async function tools() {
  const server = createGrantTapServer(), client = await connectInMemory(server);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return { result, text: textResult(result), state: (result.structuredContent ?? {}) as Record<string, unknown>,
      meta: ((result._meta as { granttap?: Record<string, string> })?.granttap ?? {}) };
  };
  return { call, close: async () => { await client.close(); await server.close(); } };
}

const SCAN = "Use the GrantTap card: the person scans its QR with GrantTap on the phone (Devices → Add a device (Scan QR)).";

test("an unpaired computer that is not signed in gets a QR whose scan signs in: an automatic account first, no passkey page", async t => {
  const { account, qrs } = computer(t, { managed: true });
  const { call, close } = await tools();
  t.after(close);
  const { state, text, meta } = await call("connect");
  assert.equal(state.status, "pairing", "the QR waits on the card");
  assert.match(meta.qrDataUrl ?? "", /^data:image\/png;base64,/);
  assert.equal(state.qrSignsIn, true, "the card knows this QR carries a grant");
  assert.equal(state.passkeyUrl, undefined, "no sign-in page: the scan is the sign-in");
  assert.deepEqual(account(), ["POST https://granttap.com/api/account/machines/automatic",
    "POST https://granttap.com/api/account/machine/pairing-grants"], "an automatic account, then the QR's grant");
  assert.equal(qrs(), 1);
  assert.deepEqual(loadAccountLink(), AUTOMATIC);
  assert.equal((state.accountLink as { state: string }).state, "ok");
  assert.equal((state.accountLink as { automatic: boolean }).automatic, true);
  assert.ok(text.includes(SCAN));
  assert.match(text, /The scan pairs the phone and, with a GrantTap app that has QR sign-in, signs in with no passkey: this computer joins the phone's GrantTap account, or the phone joins this computer's\. With an older GrantTap app the scan only pairs; sign_in then signs this computer in\. Show the QR only to the person at this computer\. This computer had no GrantTap account, so GrantTap made an automatic one for it \(no passkey\)\./);
  assert.match(text, /Account: signed in automatically: an automatic GrantTap account with no passkey or login yet \(sign_in adds one/);
});

test("an unpaired computer that is signed in also gets the QR: its scan signs the phone in to this computer's account", async t => {
  const { account, qrs } = computer(t, { managed: true });
  signIn();
  recordAccountCheck("poll", { kind: "valid" });
  const { call, close } = await tools();
  t.after(close);
  const status = await call("connection_status");
  assert.equal(status.state.status, "disconnected");
  assert.match(status.text, /Call connect: it shows a one-time QR on the GrantTap card; scanning it with GrantTap pairs the phone and, with a GrantTap app that has QR sign-in, signs this computer in, with no passkey\./);
  const { state, text } = await call("connect");
  assert.equal(state.status, "pairing");
  assert.equal(state.passkeyUrl, undefined);
  assert.deepEqual(account(), ["POST https://granttap.com/api/account/machine/pairing-grants"], "the saved sign-in is kept");
  assert.equal(qrs(), 1);
  assert.deepEqual(state.accountLink, { state: "ok", reason: "Signed in.", checkedAt: (state.accountLink as { checkedAt: number }).checkedAt,
    answeredBy: null, automatic: false });
  assert.equal(state.accountLinkSaved, true);
  assert.match(text, /Account: signed in; a phone signed in to the same account links this computer by itself\./);
  assert.ok(text.includes(SCAN));
  assert.doesNotMatch(text, /made an automatic one/);
  const lease = new AccountPollLease("monitor");
  assert.equal(lease.claim(), true);
  t.after(() => lease.release());
  const again = await call("connection_status");
  assert.equal((again.state.accountLink as { answeredBy: string }).answeredBy, "monitor", "who answers the phone is visible");
  assert.equal(desktopStatusSnapshot().accountLink.state, "ok", "the Mac app reads the same state");
  assert.equal(desktopStatusSnapshot().accountLink.automatic, false);
  const qr = await call("reconnect", { confirmed: true });
  assert.equal(qr.state.status, "pairing", "reconnect shows a new QR");
  assert.equal(qrs(), 2);
});

test("a paired computer signed out by GrantTap: tools say how to sign in again, connect makes a new account and a reconnect QR", async t => {
  const { account, qrs } = computer(t, { managed: true });
  paired(MANAGED);
  signIn();
  recordAccountCheck("poll", { kind: "revoked", reason: "Machine access revoked." });
  const { call, close } = await tools();
  t.after(close);
  const status = await call("connection_status");
  assert.equal((status.state.accountLink as { state: string }).state, "revoked");
  assert.equal(status.state.accountLinkSaved, false);
  assert.match(status.text, /Account: GrantTap signed this computer out of its account \(Machine access revoked\)\. Sign it in again: show a new QR: call connect \(or run `granttap phone reconnect` in Terminal, or tap Show a QR on the GrantTap card\) and have the person scan it with GrantTap on the phone; the scan signs it in\./);
  assert.match(status.text, /Call connect: it gives this computer an automatic GrantTap account and shows a new QR on the card/);
  const notified = await call("notify", { message: "Build finished" });
  assert.equal(notified.result.isError, true);
  assert.match(notified.text, /^GrantTap signed this computer out of its account/);
  const connected = await call("connect");
  assert.equal(connected.state.status, "pairing", "a reconnect QR on the card");
  assert.equal(connected.state.passkeyUrl, undefined);
  assert.deepEqual(account(), ["POST https://granttap.com/api/account/machines/automatic",
    "POST https://granttap.com/api/account/machine/pairing-grants"]);
  assert.equal(qrs(), 1);
  assert.deepEqual(loadAccountLink(), AUTOMATIC, "a fresh automatic account replaces the revoked sign-in");
  assert.match(connected.text, /GrantTap made an automatic one for it \(no passkey\)\./);
  recordAccountCheck("admission", { kind: "not_covered", state: "no_subscription", reason: "No active managed access." });
  const automatic = await call("ask_yes_no", { question: "Deploy?" });
  assert.match(automatic.text, /^This computer is signed in to an automatic GrantTap account \(no passkey or login yet\), and that account has no subscription\. Show a new QR \(reconnect, after the person confirms, or `granttap phone reconnect` in Terminal\)/);
  saveAccountLink({ ...AUTOMATIC, automatic: false });
  recordAccountCheck("admission", { kind: "not_covered", state: "seat_limit", reason: "Every computer place is in use." });
  const uncovered = await call("ask_yes_no", { question: "Deploy?" });
  assert.match(uncovered.text, /^This computer is signed in, but not covered by your GrantTap subscription \(Every computer place is in use\)\. Every computer place on the plan is in use: turn another computer off under Managed computers \(https:\/\/granttap\.com\/account#managed-computers\)/);
});

test("sign_in and its old name offer one optional page to add a passkey or login, or join an existing account", async t => {
  const { asked } = computer(t, { managed: true });
  paired(MANAGED);
  saveAccountLink(AUTOMATIC);
  const { call, close } = await tools();
  t.after(close);
  const signedIn = await call("sign_in");
  const alias = await call("connect_with_passkey");
  assert.match(String(signedIn.state.passkeyUrl), PAGE);
  assert.equal(signedIn.meta.passkeyUrl, signedIn.state.passkeyUrl);
  assert.equal(alias.state.passkeyUrl, signedIn.state.passkeyUrl, "one sign-in page at a time");
  assert.ok(signedIn.text.includes(`Optional sign-in page: give the person ${String(signedIn.state.passkeyUrl)} (one use, valid 15 minutes`));
  assert.match(signedIn.text, /give this computer's automatic GrantTap account its first passkey or login, or sign this computer in to an account they already have \(its automatic account goes along when it holds nothing but this computer; otherwise this computer moves alone\)\. The passkey or password is entered only on that page, never in chat\./);
  const connected = await call("connect");
  assert.equal(connected.state.status, "paired", "signed in (automatically): connect shows the card, no QR");
  assert.equal(asked.some(line => line.includes("/pair/")), false);
});

test("a QR GrantTap's account service could give no sign-in comes with the sign-in page, as before QR sign-in", async t => {
  const { account, qrs } = computer(t, { managed: true, automatic: 404 });
  const { call, close } = await tools();
  t.after(close);
  const { state, text, meta } = await call("connect");
  assert.equal(state.status, "pairing", "the QR still pairs");
  assert.equal(qrs(), 1);
  assert.equal(state.qrSignsIn, false, "the card says this QR only pairs");
  assert.match(String(state.passkeyUrl), PAGE);
  assert.equal(meta.passkeyUrl, state.passkeyUrl);
  assert.deepEqual(account(), ["POST https://granttap.com/api/account/machines/automatic"], "no grant without an account");
  assert.equal(loadAccountLink(), null);
  assert.ok(text.includes("This QR pairs the phone but carries no account sign-in: GrantTap's account service does not make "
    + `automatic accounts yet. To sign this computer in now, give the person ${String(state.passkeyUrl)} (one use`),
  "the reason, not 'could not be reached', and the way in");
});

test("on its own relay a paired computer needs no account: connect shows the card and tools do not blame the account", async t => {
  const { asked, relayUrl } = computer(t);
  paired(relayUrl);
  const { call, close } = await tools();
  t.after(close);
  const connected = await call("connect");
  assert.equal(connected.state.status, "paired");
  assert.equal(existsSync(join(String(process.env.GRANTTAP_CONFIG_DIR), "account-link.json")), false, "no account is made");
  assert.equal(asked.some(line => line.includes("/pair/") || line.includes("/api/account/")), false);
  assert.match(connected.text, /Account: not signed in; this computer's own relay needs no GrantTap account\./);
  const notified = await call("notify", { message: "Build finished" });
  assert.equal(notified.result.isError, true);
  assert.match(notified.text, /^GrantTap could not reach its relay from this computer just now\./, "not an account problem");
});

test("a sign-in page the account service does not accept is an error that says so", async t => {
  computer(t, { publish: 503 });
  const { call, close } = await tools();
  t.after(close);
  const { result, text } = await call("sign_in");
  assert.equal(result.isError, true);
  assert.equal(text, "GrantTap could not start the sign-in. Check that granttap.com is reachable and try again.");
});

test("a QR whose helper could not be installed says why, and what the person runs, while it is on the card", t => {
  const { relayUrl } = computer(t);
  paired(relayUrl);
  const state = new ConnectionState();
  const room = (JSON.parse(readFileSync(machineConfigPath(), "utf8")) as { room: string }).room;
  const detail = "GrantTap runs from npm's temporary npx cache, which a Linux service cannot start from.";
  state.remember({ room, expiresAt: Date.now() + 60_000, pairingUri: "u", qrDataUrl: "q", helperProblem: detail });
  const shown = connectionResult(state);
  assert.equal((shown.structuredContent as { backgroundHelper?: string }).backgroundHelper, detail);
  assert.ok(textResult(shown).includes(`Background helper not installed, so GrantTap will not start by itself when the `
    + `person signs in to this computer: ${detail} To fix it, the person runs npm install -g granttap-mcp and then `
    + "granttap setup in a terminal on this computer"));
  const later = connectionResult(state, undefined, {});
  assert.ok(textResult(later).includes(detail), "connection_status repeats it while the QR is open");
  state.remember({ room, expiresAt: Date.now() + 60_000, pairingUri: "u", qrDataUrl: "q" });
  assert.equal("backgroundHelper" in (connectionResult(state).structuredContent ?? {}), false);
  assert.doesNotMatch(textResult(connectionResult(state)), /Background helper/);
});
