import assert from "node:assert/strict";
import test from "node:test";
import type { MailboxPeek } from "../../../../mcp/src/oauth/session/mailbox-claim";
import { accountLinkStatus } from "../../account-link-state";
import { loadAccountLink, saveAccountLink } from "../../account-recovery/link";
import { awaitQrScan, followAccountMove } from "..";
import { ACCOUNT, isolated, MACHINE, ORIGIN, PHONE_ACCOUNT, service, TOKEN } from "./support";

const MOVE_LINE = `[account] this computer moved to GrantTap account ${PHONE_ACCOUNT.slice(0, 8)}… (joined by a phone scan or a merge)\n`;
const target = { httpBase: "https://relay.granttap.com", mailboxId: "a".repeat(32) };

/** A mailbox the phone takes after `takenAfter` looks; every answer after that is empty. */
function mailbox(takenAfter: number): () => Promise<MailboxPeek> {
  let looks = 0;
  return async () => (++looks <= takenAfter ? "occupied" : "empty");
}

test("a phone scan that joined this computer to the phone's account is followed once, token and machine kept", async t => {
  const { log } = isolated(t);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN, automatic: true });
  const { request, calls } = service(() => Response.json({ accountId: PHONE_ACCOUNT, machineId: MACHINE, automatic: false }));
  const move = await followAccountMove({ origin: ORIGIN, request });
  assert.deepEqual(loadAccountLink(), { accountId: PHONE_ACCOUNT, machineId: MACHINE, machineToken: TOKEN, automatic: false });
  assert.equal(move.moved, true);
  assert.equal(move.accountId, PHONE_ACCOUNT);
  assert.equal(move.automatic, false);
  assert.equal(move.state, "ok");
  assert.equal(accountLinkStatus().state, "ok");
  assert.equal(calls[0]?.authorization, `Bearer ${TOKEN}`);
  assert.equal((await followAccountMove({ origin: ORIGIN, request })).moved, false, "the second check finds it there");
  assert.deepEqual(log, [MOVE_LINE]);
});

test("another machine id in the answer is a server bug: logged once, the sign-in is kept", async t => {
  const { log } = isolated(t);
  const saved = { accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN };
  saveAccountLink(saved);
  const { request } = service(() => Response.json({ accountId: PHONE_ACCOUNT, machineId: "55555555-5555-4555-8555-555555555555" }));
  for (let i = 0; i < 3; i++) assert.equal((await followAccountMove({ origin: ORIGIN, request })).moved, false);
  assert.deepEqual(loadAccountLink(), saved);
  assert.deepEqual(log, ["[account] GrantTap's account service named another computer (55555555…) for this computer's "
    + "sign-in; keeping the saved sign-in\n"]);
});

test("without an account service a follow only reads the saved state", async t => {
  isolated(t);
  assert.deepEqual(await followAccountMove(), { state: "none", reason: "This computer is not signed in to a GrantTap account.",
    checkedAt: null, moved: false, accountId: null, automatic: false });
});

test("a CLI waiting on its QR hears the scan and the move of an automatic account", async t => {
  isolated(t);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN, automatic: true });
  let checks = 0;
  const { request } = service(() => Response.json({ accountId: ++checks < 3 ? ACCOUNT : PHONE_ACCOUNT, machineId: MACHINE,
    automatic: checks < 3 }));
  const scan = await awaitQrScan(target, { origin: ORIGIN, request, peek: mailbox(2), claimIntervalMs: 1, pollMs: 1 });
  assert.deepEqual(scan, { scanned: true, moved: true, accountId: PHONE_ACCOUNT });
  assert.equal(checks, 3);
});

test("an automatic account the phone joined stays, and is followed only up to followMs", async t => {
  isolated(t);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN, automatic: true });
  const { request, calls } = service(() => Response.json({ accountId: ACCOUNT, machineId: MACHINE, automatic: true }));
  const started = Date.now();
  const scan = await awaitQrScan(target, { origin: ORIGIN, request, peek: mailbox(1), claimIntervalMs: 1, pollMs: 5,
    followMs: 60 });
  assert.deepEqual(scan, { scanned: true, moved: false, accountId: ACCOUNT });
  assert.ok(calls.length >= 2 && Date.now() - started < 2_000);
});

test("a credentialed account never moves on a scan, so one check answers at once", async t => {
  isolated(t);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN });
  const { request, calls } = service(() => Response.json({ accountId: ACCOUNT, machineId: MACHINE, automatic: false }));
  const scan = await awaitQrScan(target, { origin: ORIGIN, request, peek: mailbox(1), claimIntervalMs: 1, followMs: 60_000 });
  assert.deepEqual(scan, { scanned: true, moved: false, accountId: ACCOUNT });
  assert.equal(calls.length, 1);
});

test("a QR with no grant (an own relay) reports the scan and never asks the account service", async t => {
  isolated(t);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN, automatic: true });
  const { request, calls } = service(() => Response.json({ accountId: PHONE_ACCOUNT, machineId: MACHINE }));
  let scannedAt = 0;
  const scan = await awaitQrScan(target, { origin: ORIGIN, request, peek: mailbox(1), claimIntervalMs: 1,
    follow: false, onScanned: () => { scannedAt += 1; } });
  assert.deepEqual(scan, { scanned: true, moved: false, accountId: ACCOUNT });
  assert.equal(scannedAt, 1, "the scan is told at once");
  assert.equal(calls.length, 0);
});

test("no scan: the QR expired, the relay cannot tell, or the wait was stopped", async t => {
  isolated(t);
  const { request, calls } = service(() => Response.json({}));
  const options = { origin: ORIGIN, request, claimIntervalMs: 1 };
  assert.deepEqual(await awaitQrScan({ ...target, expiresAt: Date.now() + 30 }, { ...options, peek: async () => "occupied" }),
    { scanned: false, moved: false });
  assert.deepEqual(await awaitQrScan(target, { ...options, peek: async () => "unsupported" }), { scanned: false, moved: false });
  assert.deepEqual(await awaitQrScan(target, { ...options, peek: async () => "error" }), { scanned: false, moved: false });
  const stop = new AbortController();
  const waiting = awaitQrScan(target, { ...options, peek: async () => "occupied", signal: stop.signal });
  setTimeout(() => stop.abort(), 20);
  assert.deepEqual(await waiting, { scanned: false, moved: false });
  assert.equal(calls.length, 0);
});
