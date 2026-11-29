import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openWithTransferKey } from "../../packages/core/crypto";
import { phonePairingPath } from "../../apps/bridge/src/config";
import { loadAccountLink } from "../../apps/bridge/src/account-recovery/link";
import { resetAccountCheckFailures } from "../../apps/bridge/src/account-link-state";
import { ensureComputerAccount } from "../../apps/bridge/src/account-pairing";
import { writeNetworkSettings } from "../../apps/bridge/src/device-network/settings";
import { createOneTimePairing } from "../../apps/bridge/src/pairing";

const ORIGIN = "https://granttap.test";
const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const MACHINE = "22222222-2222-4222-8222-222222222222";
const TOKEN = "A".repeat(43);
const GRANT = "G".repeat(43);

/**
 * A computer on GrantTap's relay with a fake account service and relay behind `fetch`: nothing reaches
 * granttap.com or relay.granttap.com. `account` answers the account service; the relay keeps the mailbox.
 */
async function managedComputer(t: TestContext, account: (url: string) => Response | Promise<Response>) {
  const root = await mkdtemp(join(tmpdir(), "granttap-pairing-account-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  process.env.GRANTTAP_WEBSITE_ORIGIN = ORIGIN;
  resetAccountCheckFailures();
  t.mock.method(process.stderr, "write", () => true);
  t.after(async () => {
    delete process.env.GRANTTAP_CONFIG_DIR; delete process.env.GRANTTAP_WEBSITE_ORIGIN;
    await rm(root, { recursive: true, force: true });
  });
  const mailboxes: string[] = [];
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://relay.granttap.com/pair/")) {
      mailboxes.push(String(init?.body));
      return new Response(null, { status: 201 });
    }
    assert.ok(url.startsWith(`${ORIGIN}/api/account/`), `unexpected request ${url}`);
    asked.push(url.slice(ORIGIN.length));
    return account(url);
  });
  return { mailboxes, asked };
}

function opened(mailbox: string, transferKey: string): Record<string, unknown> {
  const sealed = JSON.parse(mailbox) as { nonce: string; box: string };
  return openWithTransferKey(sealed.nonce, sealed.box, transferKey) as Record<string, unknown>;
}

const service = (url: string) => url.endsWith("/machines/automatic")
  ? Response.json({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN, automatic: true }, { status: 201 })
  : Response.json({ grant: GRANT, expiresAt: Date.now() + 15 * 60_000 }, { status: 201 });

test("an unsigned computer's QR signs it in automatically and seals the account grant into the mailbox only", async t => {
  const { mailboxes, asked } = await managedComputer(t, service);
  const pairing = await createOneTimePairing("wss://relay.granttap.com", { installHooks: false });
  assert.deepEqual(pairing.account, { state: "created", grant: true });
  assert.deepEqual(asked, ["/api/account/machines/automatic", "/api/account/machine/pairing-grants"]);
  assert.equal(loadAccountLink()?.automatic, true);
  const payload = opened(mailboxes[0]!, pairing.transferKey);
  const { account, ...phone } = payload;
  assert.deepEqual(phone, JSON.parse(JSON.stringify(pairing.phoneCfg)), "the mailbox holds the phone half plus the grant");
  assert.deepEqual(account, { v: 1, origin: ORIGIN, grant: GRANT,
    expiresAt: (account as { expiresAt: number }).expiresAt, machineId: MACHINE, automatic: true });
  assert.equal(JSON.stringify(pairing).includes(GRANT), false, "never in the result, the URI or the manual code");
  assert.equal((await readFile(phonePairingPath(), "utf8")).includes(GRANT), false, "never in phone.pairing.json");

  // A reconnect QR keeps the account and carries a fresh grant.
  const again = await createOneTimePairing("wss://relay.granttap.com", { installHooks: false });
  assert.deepEqual(again.account, { state: "existing", grant: true });
  assert.equal(asked.filter(path => path.endsWith("/machines/automatic")).length, 1);
});

test("account: false and an unavailable account service both still make the QR, without a grant", async t => {
  let down = false;
  const { mailboxes, asked } = await managedComputer(t, url => {
    if (down) throw new TypeError("fetch failed");
    return service(url);
  });
  const plain = await createOneTimePairing("wss://relay.granttap.com", { installHooks: false, account: false });
  assert.deepEqual(plain.account, { state: "skipped", grant: false });
  assert.deepEqual(asked, []);
  assert.equal("account" in opened(mailboxes[0]!, plain.transferKey), false);
  down = true;
  const offline = await createOneTimePairing("wss://relay.granttap.com", { installHooks: false });
  assert.deepEqual(offline.account, { state: "unavailable", grant: false,
    reason: "GrantTap's account service could not be reached (TypeError)." });
  assert.equal("account" in opened(mailboxes[1]!, offline.transferKey), false);
  assert.equal(loadAccountLink(), null);
});

test("a direct or self-hosted device network never asks GrantTap's account service, though the pairing names its relay", async t => {
  const root = await mkdtemp(join(tmpdir(), "granttap-pairing-own-relay-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  process.env.GRANTTAP_WEBSITE_ORIGIN = ORIGIN;
  t.mock.method(process.stderr, "write", () => true);
  t.after(async () => {
    delete process.env.GRANTTAP_CONFIG_DIR; delete process.env.GRANTTAP_WEBSITE_ORIGIN;
    await rm(root, { recursive: true, force: true });
  });
  const asked: string[] = [];
  const mailboxes: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    asked.push(String(input));
    if (String(input).includes("/pair/")) mailboxes.push(String(init?.body));
    return new Response(null, { status: 201 });
  });
  for (const mode of ["selfHosted", "direct"] as const) {
    writeNetworkSettings({ mode, endpoint: "wss://own.example", port: 3201 });
    // connect, setup, `granttap phone add` and the Mac app all pass GrantTap's relay; routing replaces it afterwards.
    const pairing = await createOneTimePairing("wss://relay.granttap.com", { installHooks: false });
    assert.deepEqual(pairing.account, { state: "skipped", grant: false }, mode);
    assert.equal("account" in opened(mailboxes.at(-1)!, pairing.transferKey), false, mode);
  }
  assert.deepEqual(asked.filter(url => url.startsWith(ORIGIN)), [], "no automatic account, no grant");
  assert.equal(loadAccountLink(), null);
  const ensured = await ensureComputerAccount();
  assert.equal(ensured.state, "skipped", "a paired computer's saved relay is routed before the account step");
  assert.deepEqual(asked.filter(url => url.startsWith(ORIGIN)), []);
});
