import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { recordAccountCheck, resetAccountCheckFailures } from "../../../../bridge/src/account-link-state";
import { saveAccountLink } from "../../../../bridge/src/account-recovery/link";
import { accountLine, accountLinkNow, accountProblem, accountStateLine, type AccountLinkSnapshot } from "../account-status";

const AUTOMATIC = { accountId: "33333333-3333-4333-8333-333333333333", machineId: "44444444-4444-4444-8444-444444444444",
  machineToken: "B".repeat(43), automatic: true };
const at = (state: AccountLinkSnapshot["state"], extra: Partial<AccountLinkSnapshot> = {}): AccountLinkSnapshot =>
  ({ state, reason: "", checkedAt: 1, answeredBy: null, automatic: false, ...extra });

function isolated(t: TestContext): void {
  const root = mkdtempSync(join(tmpdir(), "granttap-account-status-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  resetAccountCheckFailures();
  t.mock.method(process.stderr, "write", () => true);
  t.after(() => { delete process.env.GRANTTAP_CONFIG_DIR; rmSync(root, { recursive: true, force: true }); });
}

test("automatic is read from the saved sign-in, and only while this computer is signed in", t => {
  isolated(t);
  assert.deepEqual(accountLinkNow(), { state: "none", reason: "This computer is not signed in to a GrantTap account.",
    checkedAt: null, automatic: false });
  saveAccountLink(AUTOMATIC);
  assert.equal(accountLinkNow().automatic, true);
  recordAccountCheck("poll", { kind: "revoked", reason: "Machine access revoked." });
  assert.equal(accountLinkNow().automatic, false, "a signed-out account is nothing to add a passkey to");
  saveAccountLink({ ...AUTOMATIC, machineToken: "C".repeat(43), automatic: false });
  assert.equal(accountLinkNow().automatic, false);
});

test("a tool blames the account only for a paired computer on GrantTap's relay, and says which QR signs it in", () => {
  for (const state of ["none", "revoked", "no_subscription", "seat_limit"] as const) {
    assert.equal(accountProblem(at(state), false), null, `${state} on an own relay or unpaired is no account problem`);
  }
  assert.match(accountProblem(at("none"), true)!, /^This computer is not signed in to a GrantTap account yet, so it cannot use GrantTap's relay\. Sign it in: show a new QR: call connect \(or run `granttap phone reconnect` in Terminal, or tap Show a QR on the GrantTap card\) and have the person scan it with GrantTap on the phone; the scan signs it in, with no passkey\.$/);
  assert.match(accountProblem(at("revoked", { reason: "Machine access revoked." }), true)!,
    /^GrantTap signed this computer out of its account \(Machine access revoked\)\. Sign it in again: show a new QR/);
  assert.match(accountProblem(at("no_subscription", { automatic: true }), true)!,
    /^This computer is signed in to an automatic GrantTap account \(no passkey or login yet\), and that account has no subscription\..*the scan moves this computer there\./);
  assert.match(accountProblem(at("no_subscription", { reason: "No active managed access." }), true)!,
    /^This computer is signed in, but not covered by your GrantTap subscription \(No active managed access\)\. Subscribe in GrantTap/);
  assert.equal(accountProblem(at("ok", { automatic: true }), true), null);
});

test("the account line says the QR signs an unpaired computer in, and when the account is automatic", () => {
  assert.equal(accountLine(at("none"), true, false),
    "Account: not signed in yet; scanning this computer's pairing QR with GrantTap signs it in, with no passkey.");
  assert.equal(accountLine(at("revoked"), true, false),
    "Account: not signed in yet; scanning this computer's pairing QR with GrantTap signs it in, with no passkey.");
  assert.equal(accountLine(at("none"), false), "Account: not signed in; this computer's own relay needs no GrantTap account.");
  assert.match(accountLine(at("none"), true), /^Account: This computer is not signed in to a GrantTap account yet/);
  assert.match(accountLine(at("ok", { automatic: true, checkedAt: null }), true),
    /^Account: signed in automatically \(not confirmed yet\): an automatic GrantTap account with no passkey or login yet \(sign_in adds one/);
  assert.equal(accountLine(at("ok"), true), "Account: signed in; a phone signed in to the same account links this computer by itself.");
});

test("granttap status and setup name the QR command that signs this computer in", () => {
  assert.equal(accountStateLine(at("none"), false, true), "Not signed in — show a QR with granttap phone add and scan it with GrantTap");
  assert.equal(accountStateLine(at("none"), true, true), "Not signed in — show a QR with granttap phone reconnect and scan it with GrantTap");
  assert.equal(accountStateLine(at("revoked"), true, true),
    "Signed out by GrantTap — show a QR with granttap phone reconnect and scan it with GrantTap");
  assert.equal(accountStateLine(at("none"), true, false), "Not signed in (this computer's own relay needs no account)");
  assert.equal(accountStateLine(at("ok", { automatic: true }), true, true),
    "Signed in automatically, no passkey or login yet (optional: granttap sign-in)");
  assert.equal(accountStateLine(at("ok", { checkedAt: null }), true, true), "Signed in (not confirmed yet)");
  assert.equal(accountStateLine(at("no_subscription", { reason: "No active managed access." }), true, true),
    "Not covered: No active managed access.");
  assert.equal(accountStateLine(at("unreachable"), true, true), "Signed in; account service not answering");
});
