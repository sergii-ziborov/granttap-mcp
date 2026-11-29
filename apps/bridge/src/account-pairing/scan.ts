import { peekPairingMailbox, watchMailboxClaim } from "../../../mcp/src/oauth/session/mailbox-claim";
import { accountLinkStatus, verifyAccountIdentity, type AccountLinkStatus } from "../account-link-state";
import { loadAccountLink, type AccountLink } from "../account-recovery/link";
import { serviceOrigin, type AccountServiceOptions } from "./service";

/** The account-link state after an identity check, and where this computer's sign-in now belongs. */
export type AccountMove = AccountLinkStatus & { moved: boolean; accountId: string | null; automatic: boolean };
/** The one-time mailbox a QR points to, on the relay that holds it (`OneTimePairing.httpBase`, `.mailboxId`). */
export type QrScanTarget = { httpBase: string; mailboxId: string; expiresAt?: number };
/** `scanned`: a phone opened the QR's mailbox. `moved`: this computer then joined another account. */
export type QrScan = { scanned: boolean; moved: boolean; accountId?: string };
export type AwaitQrScanOptions = AccountServiceOptions & {
  /**
   * Follow the account after the scan (default true). False for a QR that carries no account grant, such as
   * one for the computer's own relay: its scan cannot move the account, so the account service is not asked.
   */
  follow?: boolean;
  /** Called once, as soon as a phone opened the QR's mailbox, before the account is followed. */
  onScanned?: () => void;
  /** How long to follow the account after the scan (default two minutes). */
  followMs?: number;
  /** Between two identity checks while following (default three seconds). */
  pollMs?: number;
  /** Between two mailbox checks while waiting for the scan (default two seconds). */
  claimIntervalMs?: number;
  peek?: typeof peekPairingMailbox;
};

const QR_LIFETIME_MS = 15 * 60_000;
const FOLLOW_MS = 2 * 60_000;
const POLL_MS = 3_000;
const MAILBOX_ERRORS = 8;

function moveOf(status: AccountLinkStatus, link: AccountLink | null, moved: boolean): AccountMove {
  return { ...status, moved, accountId: link?.accountId ?? null, automatic: link?.automatic === true };
}

/**
 * Ask the account service which account this computer's machine belongs to now and follow a move (a phone
 * scan joined it to the phone's account, or a merge): `account-link.json` keeps the machine id and token
 * and takes the new account (`account-link-state/identity.ts`, which logs the move once). Never throws.
 */
export async function followAccountMove(options: AccountServiceOptions = {}): Promise<AccountMove> {
  try {
    const origin = serviceOrigin(options);
    if (!origin) return moveOf(accountLinkStatus(), loadAccountLink(), false);
    const checked = await verifyAccountIdentity(origin, options.request ?? fetch, options.signal);
    return moveOf(checked.status, checked.link, checked.moved);
  } catch {
    return moveOf({ state: "none", reason: "This computer's sign-in could not be read.", checkedAt: null }, null, false);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal?.aborted) { resolve(); return; }
    const timer = setTimeout(done, ms);
    function done(): void { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** True once the phone took the mailbox (`watchMailboxClaim`); false when it expired, or the relay cannot tell. */
function mailboxClaimed(target: QrScanTarget, options: AwaitQrScanOptions): Promise<boolean> {
  const expiresAt = target.expiresAt ?? Date.now() + QR_LIFETIME_MS;
  const peek = options.peek ?? peekPairingMailbox;
  return new Promise(resolve => {
    let errors = 0;
    let settled = false;
    let stop = (): void => {};
    const finish = (scanned: boolean): void => {
      if (settled) return;
      settled = true;
      stop();
      clearTimeout(expiry);
      options.signal?.removeEventListener("abort", aborted);
      resolve(scanned);
    };
    const aborted = (): void => finish(false);
    // The watch stops by itself on these answers; the wait ends with it.
    const watched: typeof peekPairingMailbox = async (base, id) => {
      const state = await peek(base, id);
      errors = state === "error" ? errors + 1 : 0;
      if (state === "unsupported" || errors >= MAILBOX_ERRORS) finish(false);
      return state;
    };
    const expiry = setTimeout(() => finish(false), Math.max(0, expiresAt - Date.now()));
    if (options.signal?.aborted) { finish(false); return; }
    options.signal?.addEventListener("abort", aborted, { once: true });
    stop = watchMailboxClaim(target.httpBase, target.mailboxId, expiresAt, () => finish(true),
      { peek: watched, intervalMs: options.claimIntervalMs, maxErrors: MAILBOX_ERRORS });
  });
}

/**
 * After the scan: an automatic account moves into the phone's when the phone had one, so follow it for up
 * to `followMs`. A credentialed account never moves on a scan (the phone joins it instead), so one check
 * says all there is to say.
 */
async function followAfterScan(before: AccountLink, options: AwaitQrScanOptions): Promise<Omit<QrScan, "scanned">> {
  const deadline = Date.now() + (options.followMs ?? FOLLOW_MS);
  for (;;) {
    const now = await followAccountMove(options);
    const accountId = now.accountId ?? undefined;
    if (accountId && accountId !== before.accountId) return { moved: true, accountId };
    if (!now.automatic || Date.now() >= deadline || options.signal?.aborted) return { moved: false, accountId };
    await sleep(options.pollMs ?? POLL_MS, options.signal);
  }
}

/**
 * For a CLI that shows a QR and waits: resolve once a phone opened the QR's mailbox (HEAD /pair/<id>, as
 * `/oauth/pairing` does) and this computer's account settled. Never throws; `signal` stops the wait.
 */
export async function awaitQrScan(target: QrScanTarget, options: AwaitQrScanOptions = {}): Promise<QrScan> {
  let before: AccountLink | null = null;
  try {
    before = loadAccountLink();
    if (!await mailboxClaimed(target, options)) {
      return { scanned: false, moved: false, ...(before ? { accountId: before.accountId } : {}) };
    }
    try { options.onScanned?.(); } catch { /* the caller's report never ends the wait */ }
    if (!before) return { scanned: true, moved: false };
    if (options.follow === false) return { scanned: true, moved: false, accountId: before.accountId };
    return { scanned: true, ...await followAfterScan(before, options) };
  } catch {
    return { scanned: false, moved: false, ...(before ? { accountId: before.accountId } : {}) };
  }
}
