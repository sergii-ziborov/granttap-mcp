import { win32 } from "node:path";
import type { AccountLinkStatus } from "../../../bridge/src/account-link-state";

export const SIGN_IN_USAGE = [
  "Usage: granttap sign-in [--no-open]",
  "",
  "Optional. Prints a one-time granttap.com page, opens it in the browser (unless --no-open), and waits.",
  "There you give this computer's automatic GrantTap account its first passkey or login, or sign this",
  "computer in to an account you already have with its passkey or login:",
  "its automatic account goes along when it holds nothing but this computer; otherwise this computer",
  "moves alone. Pairing needs none of this: with a GrantTap",
  "app that has QR sign-in, scanning the pairing QR (granttap phone add) signs this computer in. With an",
  "older GrantTap app, this page is how this computer signs in. Existing pairings stay.",
  "",
].join("\n");

/** This computer's account as saved, to say what the page changed. */
export type SavedAccount = { accountId: string; automatic: boolean };

export type SignInDeps = {
  /** The granttap.com page for this computer (`startPasskeyAccountLink`). */
  start: () => Promise<string>;
  /** Told once the page saved this computer's sign-in. */
  signedIn: (listener: () => void) => () => void;
  /** The sign-in as the account service answers for it now; it follows a merge or a move. */
  verify: () => Promise<AccountLinkStatus>;
  /** A fingerprint of the saved sign-in, to notice one that finished while the page could not say so. */
  linkFingerprint: () => string | null;
  /** The saved account, before the page and after the check. */
  account?: () => SavedAccount | null;
  paired: () => boolean;
  /** Which GrantTap process answers phones now; null when none runs. */
  answering: () => string | null;
  open?: (url: string) => void;
  write: (text: string) => void;
  timeoutMs?: number;
};

/** The pages a terminal may open: an https address with nothing a shell would read as a command. */
const OPENABLE = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?\/[A-Za-z0-9/#=?._~-]*$/;

/**
 * The system's cmd.exe by its full path. A bare `cmd` is looked up in the current directory before PATH on
 * Windows, so a cmd.exe in a checked-out repository would run instead of the shell.
 */
export function windowsShell(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? env.SYSTEMROOT;
  return win32.join(root && win32.isAbsolute(root) ? root : "C:\\Windows", "System32", "cmd.exe");
}

/**
 * How this computer opens `url` in its browser: `open` on macOS, `<SystemRoot>\System32\cmd.exe /c start ""
 * "<url>"` on Windows (verbatim, so cmd sees the empty title), `xdg-open` on Linux. Null elsewhere, or for an
 * address that is not a plain https page.
 */
export function browserCommand(platform: NodeJS.Platform, url: string, env: NodeJS.ProcessEnv = process.env):
  { command: string; args: string[]; verbatim: boolean } | null {
  if (!OPENABLE.test(url)) return null;
  if (platform === "darwin") return { command: "open", args: [url], verbatim: false };
  if (platform === "win32") return { command: windowsShell(env), args: ["/c", "start", '""', `"${url}"`], verbatim: true };
  if (platform === "linux") return { command: "xdg-open", args: [url], verbatim: false };
  return null;
}

function waitForSignIn(deps: SignInDeps, before: string | null): Promise<boolean> {
  return new Promise(resolve => {
    let off = () => {};
    const finish = (done: boolean) => { clearTimeout(timer); off(); resolve(done); };
    // Kept referenced: this wait is what keeps the command alive while the person is on the page.
    const timer = setTimeout(() => finish(deps.linkFingerprint() !== before), deps.timeoutMs ?? 15 * 60_000);
    off = deps.signedIn(() => finish(true));
  });
}

/** What the page did to an automatic account: merged into another account, or kept with a new passkey or login. */
function accountChange(before: SavedAccount | null, after: SavedAccount | null): string[] {
  if (!before?.automatic || !after) return [];
  if (after.accountId !== before.accountId) {
    return ["This computer's automatic account was merged into your GrantTap account, with its phones."];
  }
  return after.automatic ? [] : ["This computer's account now has a passkey or login."];
}

function outcome(status: AccountLinkStatus, deps: SignInDeps, change: string[]): string[] {
  if (status.state === "revoked" || status.state === "none") {
    return [`GrantTap did not accept the sign-in: ${status.reason}`, "Run granttap sign-in again."];
  }
  const lines = [status.state === "unreachable"
    ? "Signed in. GrantTap could not confirm it just now; it is checked again in the background."
    : "Signed in to GrantTap.", ...change];
  if (status.state === "seat_limit" || status.state === "no_subscription") {
    lines.push(`This computer is not covered by your subscription yet: ${status.reason}`);
  }
  lines.push(deps.paired()
    ? "Phones signed in to the same account reach this computer; nothing else to do."
    : "Pair a phone: run granttap phone add and scan the QR with GrantTap. A phone signed in to the same account "
      + "also links this computer by itself.");
  if (!deps.answering()) {
    lines.push("No GrantTap helper is running on this computer to answer the phone: run granttap setup first.");
  }
  return lines;
}

/** `granttap sign-in`: 0 when this computer ends up signed in, 1 when it does not. */
export async function runSignIn(deps: SignInDeps): Promise<number> {
  const before = deps.linkFingerprint();
  const account = deps.account?.() ?? null;
  let url: string;
  try { url = await deps.start(); } catch {
    deps.write("GrantTap could not start the sign-in: granttap.com did not accept it. Check the connection and try again.\n");
    return 1;
  }
  deps.write(["Add a passkey or login, or sign this computer in to your GrantTap account:", "", `  ${url}`, "",
    "Open it and finish there; the page works once, for 15 minutes. Your passkey or password is entered only on "
      + "that page. Waiting…", ""].join("\n"));
  deps.open?.(url);
  if (!await waitForSignIn(deps, before)) {
    deps.write("The page expired before the sign-in was confirmed. Run granttap sign-in again.\n");
    return 1;
  }
  const status = await deps.verify();
  deps.write(`${outcome(status, deps, accountChange(account, deps.account?.() ?? null)).join("\n")}\n`);
  return status.state === "revoked" || status.state === "none" ? 1 : 0;
}
