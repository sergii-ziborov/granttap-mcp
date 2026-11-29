import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AwaitQrScanOptions, QrScan, QrScanTarget } from "../../../../account-pairing";
import { saveAccountLink } from "../../../../account-recovery/link";
import { CLI_FOLLOW_MS, GRANT_OUTCOME_UNKNOWN, scanReport, STOPPED_CODE, waitForQrScan, type ScanContext } from "../scan";

const signsIn = { state: "created", grant: true } as const;
const context = (overrides: Partial<ScanContext> = {}): ScanContext => ({
  account: signsIn, again: "granttap phone reconnect", stopped: false, expired: false, automatic: false, ...overrides,
});

function isolated(t: TestContext): void {
  const root = mkdtempSync(join(tmpdir(), "granttap-qr-scan-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(() => { delete process.env.GRANTTAP_CONFIG_DIR; rmSync(root, { recursive: true, force: true }); });
}

test("a scan says only what this computer saw: its own move, or a pairing whose sign-in the phone decides", () => {
  assert.deepEqual(scanReport({ scanned: true, moved: true, accountId: "a" }, context()),
    { code: 0, lines: ["Signed in to the phone's GrantTap account."] });
  // The phone may have joined this computer's account, refused it (another account with a passkey or login), or be an
  // older GrantTap that ignores the grant: the computer cannot tell these apart, so it never claims the phone signed in.
  const unknown = scanReport({ scanned: true, moved: false }, context());
  assert.deepEqual(unknown, { code: 0, lines: [GRANT_OUTCOME_UNKNOWN] });
  assert.doesNotMatch(unknown.lines.join("\n"), /The phone signed in to this computer's account/);
  assert.match(GRANT_OUTCOME_UNKNOWN, /^The phone scanned the QR and is paired\. If GrantTap on the phone now shows it is signed in to this computer's GrantTap account, the scan signed it in\./);
  assert.deepEqual(scanReport({ scanned: true, moved: false }, context({ automatic: true })).lines, [GRANT_OUTCOME_UNKNOWN,
    "This computer's GrantTap account is automatic, with no passkey or login yet. Optional: granttap sign-in adds one, "
      + "or moves this computer into an account you already have."]);
  assert.deepEqual(scanReport({ scanned: true, moved: false }, context({ account: { state: "skipped", grant: false } })).lines,
    ["The phone scanned the QR and is paired."], "an own relay: the QR only pairs");
  assert.match(scanReport({ scanned: true, moved: false }, context({ account: { state: "unavailable", grant: false } })).lines[0]!,
    /^The phone scanned the QR and is paired, but the QR carried no GrantTap sign-in\. GrantTap's account service could not be reached\. Run granttap phone reconnect later and scan again, or run granttap sign-in/);
  assert.match(scanReport({ scanned: true, moved: false }, context({ account: { state: "unavailable", grant: false,
    reason: "GrantTap's account service does not make automatic accounts yet." } })).lines[0]!,
  /no GrantTap sign-in\. GrantTap's account service does not make automatic accounts yet\. Run/, "the reason the step gave");
});

test("no scan: Ctrl+C, an expired QR, or a relay that cannot tell", () => {
  const none: QrScan = { scanned: false, moved: false };
  assert.deepEqual(scanReport(none, context({ stopped: true, expired: true })),
    { code: STOPPED_CODE, lines: ["Stopped waiting. The QR still works until it expires; a phone that scans it pairs as usual."] });
  assert.deepEqual(scanReport(none, context({ expired: true, again: "granttap phone add" })),
    { code: 1, lines: ["The QR expired before a phone scanned it. Run granttap phone add for a new one."] });
  assert.equal(scanReport(none, context()).code, 0);
  assert.match(scanReport(none, context()).lines[0]!, /^This computer cannot tell whether a phone scanned the QR\./);
});

test("the wait watches the QR's own mailbox until it expires, stops on Ctrl+C, and reads the account after", async t => {
  isolated(t);
  saveAccountLink({ accountId: "33333333-3333-4333-8333-333333333333", machineId: "44444444-4444-4444-8444-444444444444",
    machineToken: "B".repeat(43), automatic: true });
  const out: string[] = [];
  const asked: Array<{ target: QrScanTarget; options: AwaitQrScanOptions }> = [];
  const code = await waitForQrScan({ httpBase: "https://relay.granttap.com", mailboxId: "a".repeat(32) }, 1_000, {
    account: signsIn, again: "granttap phone reconnect", write: text => { out.push(text); }, now: () => 500,
    wait: async (target: QrScanTarget, options: AwaitQrScanOptions) => {
      asked.push({ target, options });
      options.onScanned?.();
      return { scanned: true, moved: false };
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(asked.map(call => call.target), [{ httpBase: "https://relay.granttap.com", mailboxId: "a".repeat(32), expiresAt: 1_000 }]);
  assert.equal(asked[0]?.options.follow, true, "a QR with a grant follows the account");
  assert.equal(asked[0]?.options.followMs, CLI_FOLLOW_MS, "only briefly: the scan is reported first");
  assert.equal(out[0], "Waiting for the scan (up to 15 minutes; Ctrl+C stops waiting)…\n");
  assert.equal(out[1], "Scanned.\n", "the scan shows at once, before the account is followed");
  assert.match(out[2]!, /^The phone scanned the QR and is paired\. If GrantTap on the phone now shows/);
  assert.match(out[2]!, /\nThis computer's GrantTap account is automatic/);

  // An own relay's QR (no grant) never asks the account service after the scan.
  await waitForQrScan({ httpBase: "https://own.example", mailboxId: "c".repeat(32) }, 1_000, {
    account: { state: "skipped", grant: false }, again: "granttap phone reconnect", write: () => {}, now: () => 500,
    wait: async (target: QrScanTarget, options: AwaitQrScanOptions) => { asked.push({ target, options }); return { scanned: true, moved: false }; },
  });
  assert.equal(asked[1]?.options.follow, false);

  const interrupt = new AbortController();
  const stopped: string[] = [];
  const pending = waitForQrScan({ httpBase: "https://relay.granttap.com", mailboxId: "b".repeat(32) }, 1_000, {
    account: signsIn, again: "granttap phone add", write: text => { stopped.push(text); }, signal: interrupt.signal, now: () => 500,
    wait: (_target, options) => new Promise(resolve => {
      options.signal?.addEventListener("abort", () => resolve({ scanned: false, moved: false }), { once: true });
    }),
  });
  interrupt.abort();
  assert.equal(await pending, STOPPED_CODE);
  assert.match(stopped.at(-1)!, /^Stopped waiting\./);
});
