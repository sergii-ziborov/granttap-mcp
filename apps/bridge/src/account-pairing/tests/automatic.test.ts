import assert from "node:assert/strict";
import test from "node:test";
import { accountLinkStatus, recordAccountCheck } from "../../account-link-state";
import { loadAccountLink, saveAccountLink } from "../../account-recovery/link";
import { createPairing, machineConfigPath, saveConfig } from "../../config";
import { writeNetworkSettings } from "../../device-network/settings";
import { ensureComputerAccount } from "..";
import { ACCOUNT, isolated, MACHINE, MANAGED_RELAY, ORIGIN, service, TOKEN } from "./support";

const created = () => Response.json({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN, automatic: true },
  { status: 201 });

test("a computer with no sign-in gets an automatic account before its QR, saved like any sign-in", async t => {
  const { log } = isolated(t);
  const { request, calls } = service(created);
  const account = await ensureComputerAccount({ origin: ORIGIN, request, relayUrl: MANAGED_RELAY, name: () => "Studio PC" });
  assert.equal(account.state, "created");
  assert.deepEqual(account.link, { accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN, automatic: true });
  assert.deepEqual(loadAccountLink(), account.link);
  assert.deepEqual(calls, [{ url: `${ORIGIN}/api/account/machines/automatic`, method: "POST", authorization: undefined,
    body: JSON.stringify({ name: "Studio PC" }) }]);
  assert.equal(accountLinkStatus().state, "ok");
  assert.equal(typeof accountLinkStatus().checkedAt, "number", "the new sign-in counts as checked");
  assert.deepEqual(log, ["[account] this computer is signed in to a new automatic GrantTap account (no passkey); "
    + "scanning its QR with GrantTap moves it into the phone's account\n"]);

  // The next QR keeps it.
  const again = await ensureComputerAccount({ origin: ORIGIN, request, relayUrl: MANAGED_RELAY });
  assert.equal(again.state, "existing");
  assert.equal(calls.length, 1);
});

test("only GrantTap's relay with an account service makes an account; a working sign-in is kept", async t => {
  isolated(t);
  const { request, calls } = service(created);
  assert.equal((await ensureComputerAccount({ origin: ORIGIN, request, relayUrl: "wss://own.example" })).state, "skipped");
  assert.equal((await ensureComputerAccount({ request, relayUrl: MANAGED_RELAY })).state, "skipped",
    "tests have no account service unless one is given");
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN });
  recordAccountCheck("admission", { kind: "not_covered", state: "no_subscription", reason: "No plan." });
  const kept = await ensureComputerAccount({ origin: ORIGIN, request, relayUrl: MANAGED_RELAY });
  assert.equal(kept.state, "existing", "a subscription refusal is not a sign-out");
  assert.equal(calls.length, 0);
});

test("with no relay given, a computer on a direct or self-hosted network makes no account, paired or not", async t => {
  isolated(t);
  const { request, calls } = service(created);
  writeNetworkSettings({ mode: "selfHosted", endpoint: "wss://own.example", port: 3201 });
  assert.equal((await ensureComputerAccount({ origin: ORIGIN, request })).state, "skipped", "not paired yet");
  const pairing = createPairing(MANAGED_RELAY);
  saveConfig(machineConfigPath(), pairing.machineCfg);
  writeNetworkSettings({ mode: "direct", endpoint: "wss://own.example", port: 3201 });
  assert.equal((await ensureComputerAccount({ origin: ORIGIN, request })).state, "skipped",
    "machine.json still names GrantTap's relay; the route replaces it");
  writeNetworkSettings({ mode: "directLocal", endpoint: "", port: 3201 });
  assert.equal((await ensureComputerAccount({ origin: ORIGIN, request })).state, "skipped",
    "this computer's own endpoint is not GrantTap's relay");
  assert.equal(calls.length, 0);
  writeNetworkSettings({ mode: "managed", endpoint: "", port: 3201 });
  assert.equal((await ensureComputerAccount({ origin: ORIGIN, request })).state, "created");
});

test("a computer GrantTap signed out gets a fresh automatic account", async t => {
  isolated(t);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: "B".repeat(43) });
  recordAccountCheck("poll", { kind: "revoked", reason: "Machine access revoked." });
  const { request } = service(created);
  const account = await ensureComputerAccount({ origin: ORIGIN, request, relayUrl: MANAGED_RELAY });
  assert.equal(account.state, "created");
  assert.equal(loadAccountLink()?.machineToken, TOKEN);
  assert.equal(accountLinkStatus().state, "ok");
});

test("a service that cannot make an account leaves the computer as it was, one log line each", async t => {
  const { log } = isolated(t);
  const answers: Array<() => Response> = [
    () => Response.json({ code: "rate_limited" }, { status: 429 }),
    () => new Response(null, { status: 404 }),
    () => new Response(null, { status: 503 }),
    () => Response.json({ accountId: "not-a-uuid" }, { status: 201 }),
    () => { throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }); },
  ];
  for (const answer of answers) {
    const result = await ensureComputerAccount({ origin: ORIGIN, request: service(answer).request, relayUrl: MANAGED_RELAY });
    assert.equal(result.state, "unavailable");
    assert.equal(result.link, null);
    assert.ok(result.reason);
  }
  const { request, calls } = service(created);
  assert.equal((await ensureComputerAccount({ origin: "http://granttap.test", request, relayUrl: MANAGED_RELAY })).state,
    "unavailable");
  assert.equal(calls.length, 0, "a new account's token never comes over plain http");
  assert.equal(loadAccountLink(), null);
  assert.equal(log.length, 6);
  assert.match(log[0]!, /^\[account\] could not create an automatic GrantTap account for this computer: .*try again in a few minutes\.\n$/);
  assert.match(log[1]!, /does not make automatic accounts yet/);
  assert.match(log[2]!, /answered 503/);
  assert.match(log[4]!, /could not be reached \(ENOTFOUND\)/);
});

test("a sign-in another process saved while the request ran is kept", async t => {
  isolated(t);
  const other = { accountId: "44444444-4444-4444-8444-444444444444", machineId: MACHINE, machineToken: "C".repeat(43) };
  const { request } = service(() => { saveAccountLink(other); return created(); });
  const account = await ensureComputerAccount({ origin: ORIGIN, request, relayUrl: MANAGED_RELAY });
  assert.equal(account.state, "existing");
  assert.deepEqual(loadAccountLink(), other);
});
