import assert from "node:assert/strict";
import test from "node:test";
import type { AccountLinkStatus } from "../../../../bridge/src/account-link-state";
import {
  browserCommand, runSignIn, SIGN_IN_USAGE, windowsShell, type SavedAccount, type SignInDeps,
} from "../sign-in-command";

const PAGE = "https://granttap.com/connect#request=11111111-1111-4111-8111-111111111111";
const ok: AccountLinkStatus = { state: "ok", reason: "Signed in.", checkedAt: 1 };
const AUTOMATIC = "33333333-3333-4333-8333-333333333333";
const YOURS = "11111111-1111-4111-8111-111111111111";

/** The command with fakes: the page "confirms" right after it is printed unless told otherwise. */
function command(overrides: Partial<SignInDeps> & { confirm?: boolean } = {}) {
  const out: string[] = [], opened: string[] = [];
  let listener: (() => void) | null = null;
  const deps: SignInDeps = {
    start: async () => PAGE,
    signedIn: next => { listener = next; if (overrides.confirm !== false) setImmediate(() => listener?.()); return () => { listener = null; }; },
    verify: async () => ok,
    linkFingerprint: () => null,
    paired: () => false,
    answering: () => "monitor",
    open: url => { opened.push(url); },
    write: text => { out.push(text); },
    timeoutMs: 20,
    ...overrides,
  };
  return { run: () => runSignIn(deps), text: () => out.join(""), opened };
}

/** The saved account before the page, then after the check that follows it. */
function accounts(before: SavedAccount | null, after: SavedAccount | null): () => SavedAccount | null {
  let calls = 0;
  return () => (calls++ === 0 ? before : after);
}

test("granttap sign-in is optional: it prints the page, opens it, waits, and says what is next", async () => {
  assert.match(SIGN_IN_USAGE, /^Usage: granttap sign-in \[--no-open\]\n\nOptional\./);
  assert.match(SIGN_IN_USAGE, /its automatic account goes along when it holds nothing but this computer; otherwise this computer/);
  assert.match(SIGN_IN_USAGE, /scanning the pairing QR \(granttap phone add\) signs this computer in/);
  assert.match(SIGN_IN_USAGE, /automatic GrantTap account its first passkey or login/, "a credentialed account gets no second one here");
  assert.match(SIGN_IN_USAGE, /older GrantTap app, this page is how this computer signs in\./);
  const cli = command();
  assert.equal(await cli.run(), 0);
  assert.ok(cli.text().startsWith(`Add a passkey or login, or sign this computer in to your GrantTap account:\n\n  ${PAGE}\n\n`));
  assert.match(cli.text(), /Your passkey or password is entered only on that page\. Waiting…/);
  assert.deepEqual(cli.opened, [PAGE]);
  assert.match(cli.text(), /Signed in to GrantTap\.\nPair a phone: run granttap phone add and scan the QR with GrantTap\. A phone signed in to the same account also links this computer by itself\.\n$/);
  const paired = command({ paired: () => true, answering: () => null });
  assert.equal(await paired.run(), 0);
  assert.match(paired.text(), /reach this computer; nothing else to do\.\nNo GrantTap helper is running on this computer to answer the phone: run granttap setup first\.\n$/);
});

test("granttap sign-in says what the page did to an automatic account: merged, or given a passkey or login", async () => {
  const merged = command({ paired: () => true,
    account: accounts({ accountId: AUTOMATIC, automatic: true }, { accountId: YOURS, automatic: false }) });
  assert.equal(await merged.run(), 0);
  assert.match(merged.text(), /Signed in to GrantTap\.\nThis computer's automatic account was merged into your GrantTap account, with its phones\.\n/);
  const kept = command({ paired: () => true,
    account: accounts({ accountId: AUTOMATIC, automatic: true }, { accountId: AUTOMATIC, automatic: false }) });
  assert.equal(await kept.run(), 0);
  assert.match(kept.text(), /Signed in to GrantTap\.\nThis computer's account now has a passkey or login\.\n/);
  const moved = command({ paired: () => true,
    account: accounts({ accountId: YOURS, automatic: false }, { accountId: AUTOMATIC, automatic: false }) });
  assert.equal(await moved.run(), 0);
  assert.doesNotMatch(moved.text(), /merged|now has/, "only an automatic account is merged");
});

test("granttap sign-in says what went wrong: no page, an expired page, a sign-in GrantTap refused", async () => {
  const unavailable = command({ start: async () => { throw new Error("offline"); } });
  assert.equal(await unavailable.run(), 1);
  assert.match(unavailable.text(), /could not start the sign-in/);
  const expired = command({ confirm: false });
  assert.equal(await expired.run(), 1);
  assert.match(expired.text(), /The page expired before the sign-in was confirmed\. Run granttap sign-in again\.\n$/);
  let fingerprint: string | null = null;
  const unannounced = command({ confirm: false, linkFingerprint: () => fingerprint, start: async () => { fingerprint = null; setImmediate(() => { fingerprint = "new"; }); return PAGE; } });
  assert.equal(await unannounced.run(), 0, "a sign-in saved while the page could not say so still counts");
  const refused = command({ verify: async () => ({ state: "revoked", reason: "Machine access revoked.", checkedAt: 2 }) });
  assert.equal(await refused.run(), 1);
  assert.match(refused.text(), /GrantTap did not accept the sign-in: Machine access revoked\.\nRun granttap sign-in again\.\n$/);
  const uncovered = command({ verify: async () => ({ state: "seat_limit", reason: "Every computer place is in use.", checkedAt: 2 }) });
  assert.equal(await uncovered.run(), 0);
  assert.match(uncovered.text(), /not covered by your subscription yet: Every computer place is in use\./);
});

test("the page opens in the browser on macOS, Windows and Linux, and only a plain https page", () => {
  assert.deepEqual(browserCommand("darwin", PAGE), { command: "open", args: [PAGE], verbatim: false });
  assert.deepEqual(browserCommand("win32", PAGE, { SystemRoot: "D:\\Win" }),
    { command: "D:\\Win\\System32\\cmd.exe", args: ["/c", "start", '""', `"${PAGE}"`], verbatim: true },
    "start's first quoted word is the title; the shell by its full path, never a cmd.exe in the current directory");
  assert.equal(windowsShell({}), "C:\\Windows\\System32\\cmd.exe");
  assert.equal(windowsShell({ SystemRoot: "Windows" }), "C:\\Windows\\System32\\cmd.exe", "a relative root is not trusted");
  assert.deepEqual(browserCommand("linux", PAGE), { command: "xdg-open", args: [PAGE], verbatim: false });
  assert.equal(browserCommand("freebsd", PAGE), null);
  assert.deepEqual(browserCommand("win32", "https://granttap.test:8443/connect#request=abc")?.args.at(-1),
    "\"https://granttap.test:8443/connect#request=abc\"");
  for (const url of ["http://granttap.com/connect", "https://granttap.com/connect&calc", "https://granttap.com/a b",
    "https://granttap.com/%TEMP%", "https://granttap.com/\"x", "javascript:alert(1)"]) {
    assert.equal(browserCommand("win32", url), null, `${url} is never handed to a shell`);
  }
});
