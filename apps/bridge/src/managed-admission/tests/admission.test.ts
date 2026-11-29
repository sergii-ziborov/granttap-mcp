import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AccountAdmissionError, admissionOrigin, managedAdmissionOptions, usesManagedRelay } from "../index";
import { saveAccountLink } from "../../account-recovery/link";
import { accountLinkStatus, resetAccountCheckFailures } from "../../account-link-state";
import type { PeerConfig } from "../../../../../packages/core/relay-client";

const config: PeerConfig = { relayUrl: "wss://relay.granttap.com", room: "fixture-room",
  role: "machine", deviceName: "fixture", senderId: "fixture",
  myPublicKey: "fixture-key", mySecretKey: "fixture-secret", peerPublicKey: "fixture-peer" };

async function privateConfig(t: TestContext): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "granttap-admission-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  resetAccountCheckFailures();
  t.mock.method(process.stderr, "write", () => true);
  t.after(async () => { delete process.env.GRANTTAP_CONFIG_DIR; await rm(root, { recursive: true, force: true }); });
}

test("an unlinked client is still refused, and told that scanning its QR signs it in", async t => {
  await privateConfig(t);
  let asked = false;
  await assert.rejects(managedAdmissionOptions(config, async () => { asked = true; return Response.json({}); }).upgradeHeaders!(),
    (error: unknown) => error instanceof AccountAdmissionError && error.state === "none"
      && error.message === "This computer is not signed in to a GrantTap account yet, so it cannot use GrantTap's relay. "
        + "Show a new pairing QR (granttap phone reconnect, or Show a QR on the GrantTap card) and scan it with GrantTap on "
        + "your phone: the scan signs this computer in. With a GrantTap app that has no QR sign-in yet, run granttap sign-in "
        + "and use your account's passkey or login.");
  assert.equal(asked, false, "no machine token, no admission request");
  assert.equal(usesManagedRelay(config.relayUrl), true);
  assert.equal(usesManagedRelay("wss://own.example"), false);
});

test("an automatic account without a subscription is told the scan moves it to the phone's account", async t => {
  await privateConfig(t);
  saveAccountLink({ accountId: "12345678-1234-4123-8123-123456789012",
    machineId: "22345678-1234-4123-8123-123456789012", machineToken: "A".repeat(43), automatic: true });
  const refused = () => managedAdmissionOptions(config, async () => Response.json({ code: "no_subscription",
    error: "No active managed access." }, { status: 403 })).upgradeHeaders!();
  await assert.rejects(refused(), (error: unknown) => error instanceof AccountAdmissionError
    && error.state === "no_subscription" && error.message.startsWith("This computer is signed in to an automatic GrantTap "
      + "account (no passkey), and that account has no subscription.")
    && /scan it with GrantTap on a phone signed in to your account \(a GrantTap version with QR sign-in\): the scan moves this computer into that account\.$/.test(error.message));
  assert.deepEqual([accountLinkStatus().state, accountLinkStatus().reason], ["no_subscription",
    "This computer's automatic GrantTap account (no passkey) has no subscription. Scanning its QR with a phone signed "
      + "in to your account moves it there."]);
  assert.ok(accountLinkStatus().reason.length <= 200);
  // A full plan on an automatic account is still the plan's limit.
  await assert.rejects(managedAdmissionOptions(config, async () => Response.json({ code: "seat_limit", error: "Full." },
    { status: 403 })).upgradeHeaders!(), /not covered by your GrantTap subscription: Full\./);
});

test("a refused admission says whether the sign-in or the subscription is the problem, and is kept as the state", async t => {
  await privateConfig(t);
  saveAccountLink({ accountId: "12345678-1234-4123-8123-123456789012",
    machineId: "22345678-1234-4123-8123-123456789012", machineToken: "A".repeat(43) });
  const answering = (response: () => Response) => managedAdmissionOptions(config, async () => response()).upgradeHeaders!();
  await assert.rejects(answering(() => Response.json({ code: "seat_limit", error: "Every computer place is in use." },
    { status: 403 })), (error: unknown) => error instanceof AccountAdmissionError && error.state === "seat_limit"
    && /not covered by your GrantTap subscription: Every computer place is in use\./.test(error.message));
  assert.equal(accountLinkStatus().state, "seat_limit");
  await assert.rejects(answering(() => Response.json({ code: "subscription_required" }, { status: 403 })),
    (error: unknown) => error instanceof AccountAdmissionError && error.state === "no_subscription");
  assert.equal(accountLinkStatus().state, "no_subscription");
  await assert.rejects(answering(() => Response.json({ error: "Machine access revoked." }, { status: 401 })),
    (error: unknown) => error instanceof AccountAdmissionError && error.state === "revoked"
      && error.message === "GrantTap signed this computer out of its account. Show a new pairing QR (granttap phone "
        + "reconnect, or Show a QR on the GrantTap card) and scan it with GrantTap on your phone; the scan signs it in again. "
        + "With a GrantTap app that has no QR sign-in yet, run granttap sign-in and use your account's passkey or login.");
  assert.deepEqual(accountLinkStatus().state, "revoked");
  for (let i = 0; i < 4; i++) {
    await assert.rejects(managedAdmissionOptions(config, async () => { throw new TypeError("fetch failed"); }).upgradeHeaders!(),
      /could not be verified/);
  }
  assert.equal(accountLinkStatus().state, "revoked", "an unreachable service never hides a revoked sign-in");
});

test("admission asks the account service that made the machine token, so a staging token is never revoked by granttap.com", async t => {
  await privateConfig(t);
  saveAccountLink({ accountId: "12345678-1234-4123-8123-123456789012",
    machineId: "22345678-1234-4123-8123-123456789012", machineToken: "A".repeat(43), automatic: true });
  const previous = process.env.GRANTTAP_WEBSITE_ORIGIN;
  t.after(() => { if (previous === undefined) delete process.env.GRANTTAP_WEBSITE_ORIGIN; else process.env.GRANTTAP_WEBSITE_ORIGIN = previous; });
  const asked: string[] = [];
  const request: typeof fetch = async input => {
    asked.push(String(input));
    return Response.json({ ticket: "staging-ticket", expiresAt: Date.now() + 60_000 });
  };
  process.env.GRANTTAP_WEBSITE_ORIGIN = "https://staging.granttap.example/";
  assert.equal(admissionOrigin(), "https://staging.granttap.example");
  await managedAdmissionOptions(config, request).upgradeHeaders!();
  process.env.GRANTTAP_WEBSITE_ORIGIN = "http://127.0.0.1:8787";
  assert.equal(admissionOrigin(), "https://granttap.com", "a machine token never goes over plain http");
  await managedAdmissionOptions(config, request).upgradeHeaders!();
  delete process.env.GRANTTAP_WEBSITE_ORIGIN;
  await managedAdmissionOptions(config, request).upgradeHeaders!();
  assert.deepEqual(asked, ["https://staging.granttap.example/api/account/machine/admission",
    "https://granttap.com/api/account/machine/admission", "https://granttap.com/api/account/machine/admission"]);
});

test("own relays never obtain a paid lease and managed authentication failures are not hidden", async t => {
  await privateConfig(t);
  const account = { accountId: "12345678-1234-4123-8123-123456789012",
    machineId: "22345678-1234-4123-8123-123456789012", machineToken: "A".repeat(43) };
  assert.equal(saveAccountLink(account), true);
  let calls = 0;
  const request: typeof fetch = async (_url, options) => {
    calls++;
    assert.equal(options?.headers && (options.headers as Record<string, string>).authorization, `Bearer ${account.machineToken}`);
    assert.deepEqual(JSON.parse(options!.body as string), { publicKey: config.myPublicKey, room: config.room });
    return Response.json({ ticket: `ticket-${calls}`, expiresAt: Date.now() + 60_000 });
  };
  assert.deepEqual(managedAdmissionOptions({ ...config, relayUrl: "wss://own.example" }, request), {});
  assert.deepEqual(managedAdmissionOptions({ ...config, role: "phone" }, request), {});
  const options = managedAdmissionOptions(config, request);
  assert.deepEqual(await options.upgradeHeaders!(), { "X-GrantTap-Admission": "ticket-1" });
  assert.deepEqual(await options.upgradeHeaders!(), { "X-GrantTap-Admission": "ticket-2" });
  const denied = managedAdmissionOptions(config, async () => new Response(null, { status: 403 }));
  await assert.rejects(denied.upgradeHeaders!(), /computer limit/);
  for (const status of [404, 503]) {
    await assert.rejects(managedAdmissionOptions(config, async () => new Response(null, { status })).upgradeHeaders!(),
      /could not be verified/);
  }
  for (const body of [{}, { ticket: "bad", expiresAt: 1 }, { ticket: "bad", expiresAt: Date.now() + 600_000 }]) {
    await assert.rejects(managedAdmissionOptions(config, async () => Response.json(body)).upgradeHeaders!(), /invalid lease/);
  }
});
