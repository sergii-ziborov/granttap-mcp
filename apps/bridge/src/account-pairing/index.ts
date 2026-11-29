import { accountLinkStatus } from "../account-link-state";
import { ensureComputerAccount, type ComputerAccount, type EnsureAccountOptions } from "./automatic";
import { mintPairingGrant, type PairingAccountGrant } from "./grant";
import { say } from "./service";

export { ensureComputerAccount, type ComputerAccount, type EnsureAccountOptions } from "./automatic";
export { mintPairingGrant, type PairingAccountGrant } from "./grant";
export {
  awaitQrScan, followAccountMove, type AccountMove, type AwaitQrScanOptions, type QrScan, type QrScanTarget,
} from "./scan";
export type { AccountServiceOptions } from "./service";

/** What a QR's account step found or made, and the grant it seals into the mailbox (null: none). */
export type QrAccount = { account: ComputerAccount; grant: PairingAccountGrant | null };
export type PrepareQrAccountOptions = Omit<EnsureAccountOptions, "relayUrl"> & { timeoutMs?: number };

/** The whole account step of one QR, both requests together: a QR is never held up longer than this. */
export const QR_ACCOUNT_TIMEOUT_MS = 10_000;

/**
 * The account half of a pairing QR for `relayUrl` (the relay of the room): make sure this computer has an
 * account (`ensureComputerAccount`), then mint the one-time grant the sealed mailbox carries. Within
 * `QR_ACCOUNT_TIMEOUT_MS` in all; never throws, so a failure here never fails the QR.
 */
export async function prepareQrAccount(relayUrl: string, options: PrepareQrAccountOptions = {}): Promise<QrAccount> {
  try {
    const deadline = AbortSignal.timeout(options.timeoutMs ?? QR_ACCOUNT_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
    const account = await ensureComputerAccount({ ...options, relayUrl, signal });
    if (account.state !== "existing" && account.state !== "created") return { account, grant: null };
    const grant = await mintPairingGrant({ ...options, signal });
    // GrantTap signed out a sign-in no check had caught yet (the mint's 401 recorded it): a fresh automatic
    // account and its grant, once, within the same time limit.
    if (grant || account.state !== "existing" || accountLinkStatus().state !== "revoked") return { account, grant };
    const fresh = await ensureComputerAccount({ ...options, relayUrl, signal });
    if (fresh.state !== "existing" && fresh.state !== "created") return { account: fresh, grant: null };
    return { account: fresh, grant: await mintPairingGrant({ ...options, signal }) };
  } catch (error) {
    const reason = `the QR's account step failed (${error instanceof Error ? error.message : String(error)})`;
    say(`this QR carries no account sign-in: ${reason}`);
    return { account: { state: "unavailable", link: null, reason }, grant: null };
  }
}
