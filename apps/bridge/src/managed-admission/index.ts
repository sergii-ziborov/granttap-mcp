import type { PeerConfig, RelayClientOptions } from "../../../../packages/core/relay-client";
import { loadAccountLink } from "../account-recovery/link";
import {
  accountServiceOrigin, admissionAnswer, failedRequest, recordAccountCheck, type AccountLinkState,
} from "../account-link-state";

/** Said when the GrantTap app on the phone cannot sign in by QR yet: the computer then signs in on its own page. */
const OLDER_APP = "With a GrantTap app that has no QR sign-in yet, run granttap sign-in and use your account's passkey or login.";
// Admission runs only for a paired computer, so the QR is the reconnect QR (a new phone key would be `phone add`).
export const SIGN_IN_FIRST = "This computer is not signed in to a GrantTap account yet, so it cannot use GrantTap's relay. "
  + "Show a new pairing QR (granttap phone reconnect, or Show a QR on the GrantTap card) and scan it with GrantTap on "
  + `your phone: the scan signs this computer in. ${OLDER_APP}`;
export const SIGNED_OUT = "GrantTap signed this computer out of its account. Show a new pairing QR (granttap phone reconnect, "
  + `or Show a QR on the GrantTap card) and scan it with GrantTap on your phone; the scan signs it in again. ${OLDER_APP}`;
/** The state's reason when an automatic account (no passkey, no password) has no subscription: at most 200 characters. */
export const AUTOMATIC_NOT_COVERED = "This computer's automatic GrantTap account (no passkey) has no subscription. "
  + "Scanning its QR with a phone signed in to your account moves it there.";
export const AUTOMATIC_NOT_COVERED_HOW = "This computer is signed in to an automatic GrantTap account (no passkey), and that "
  + "account has no subscription. Show a new pairing QR (granttap phone reconnect, or Show a QR on the GrantTap card) and "
  + "scan it with GrantTap on a phone signed in to your account (a GrantTap version with QR sign-in): the scan moves "
  + "this computer into that account.";
const UNVERIFIED = "GrantTap account access could not be verified. Retry when the service is available.";

/** A managed relay refused this computer because of its account sign-in or subscription, not the network. */
export class AccountAdmissionError extends Error {
  constructor(readonly state: Exclude<AccountLinkState, "ok" | "unreachable">, message: string) { super(message); }
}

/**
 * Where admission is asked: the account service that made this computer's machine token (`accountServiceOrigin`,
 * which a test or staging site sets), so a token from one service is never judged, and revoked, by another.
 * Only over https; anything else, and no service at all, asks granttap.com as before.
 */
export function admissionOrigin(): string {
  const origin = accountServiceOrigin();
  try { if (origin && new URL(origin).protocol === "https:") return origin; } catch { /* not a URL */ }
  return "https://granttap.com";
}

/** The account service's answer, kept as this computer's account-link state, then turned into a ticket or a reason. */
async function admit(config: PeerConfig, request: typeof fetch): Promise<{ ticket: string; expiresAt: number }> {
  const account = loadAccountLink();
  if (!account) throw new AccountAdmissionError("none", SIGN_IN_FIRST);
  let response: Response;
  try {
    response = await request(`${admissionOrigin()}/api/account/machine/admission`, {
      method: "POST", headers: { authorization: `Bearer ${account.machineToken}`,
        "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ publicKey: config.myPublicKey, room: config.room }),
      signal: AbortSignal.timeout(8_000), redirect: "error",
    });
  } catch (error) {
    recordAccountCheck("admission", failedRequest(error), Date.now(), account);
    throw new Error(UNVERIFIED);
  }
  const answer = await admissionAnswer(response);
  // An automatic account was never bought for: the cure is the phone's account, not a plan for this one.
  const automaticUncovered = answer.kind === "not_covered" && answer.state === "no_subscription" && account.automatic === true;
  const check = automaticUncovered ? { ...answer, reason: AUTOMATIC_NOT_COVERED } : answer;
  recordAccountCheck("admission", check, Date.now(), account);
  if (check.kind === "revoked") throw new AccountAdmissionError("revoked", SIGNED_OUT);
  if (automaticUncovered) throw new AccountAdmissionError("no_subscription", AUTOMATIC_NOT_COVERED_HOW);
  if (check.kind === "not_covered") {
    throw new AccountAdmissionError(check.state, `This computer is not covered by your GrantTap subscription: ${check.reason}`);
  }
  if (check.kind === "unreachable") throw new Error(UNVERIFIED);
  const body = await response.json() as { ticket?: unknown; expiresAt?: unknown };
  if (typeof body.ticket !== "string" || body.ticket.length > 2_048
    || typeof body.expiresAt !== "number" || !Number.isSafeInteger(body.expiresAt)
    || body.expiresAt <= Date.now() || body.expiresAt > Date.now() + 360_000) {
    throw new Error("Managed admission returned an invalid lease.");
  }
  return { ticket: body.ticket, expiresAt: body.expiresAt };
}

/** Account computer identity is stable across QR rooms and provider sessions. */
export function managedAdmissionOptions(config: PeerConfig,
  request: typeof fetch = fetch): Pick<RelayClientOptions, "upgradeHeaders" | "connectionLeaseExpiresAt"> {
  if (config.role !== "machine" || !usesManagedRelay(config.relayUrl)) return {};
  let expiresAt: number | null = null;
  return { connectionLeaseExpiresAt: () => expiresAt,
    upgradeHeaders: async (): Promise<Record<string, string>> => {
      const lease = await admit(config, request);
      expiresAt = lease.expiresAt;
      return { "X-GrantTap-Admission": lease.ticket };
    } };
}

/** True when this computer's relay needs a GrantTap account sign-in (GrantTap's managed relay). */
export function usesManagedRelay(relayUrl: string): boolean {
  try {
    const url = new URL(relayUrl);
    return url.protocol === "wss:" && url.hostname === "relay.granttap.com";
  } catch { return false; }
}
