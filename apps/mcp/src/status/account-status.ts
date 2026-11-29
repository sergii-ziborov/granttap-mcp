import { z } from "zod";
import {
  ACCOUNT_LINK_STATES, accountLinkStatus, needsSignIn, notCovered, type AccountLinkStatus,
} from "../../../bridge/src/account-link-state";
import { activeAccountPoller } from "../../../bridge/src/account-recovery/lease";
import { loadAccountLink } from "../../../bridge/src/account-recovery/link";
import { DEFAULT_RELAY_URL, loadConfig } from "../../../bridge/src/config";
import { applyNetworkRoute, readNetworkSettings } from "../../../bridge/src/device-network/settings";
import { usesManagedRelay } from "../../../bridge/src/managed-admission";
import { isMachineConfigured, readOnlyMachineConfigPath } from "./pairing-status";

export const accountLinkOutput = z.object({
  state: z.enum(ACCOUNT_LINK_STATES).describe("none: no account yet (scanning this computer's pairing QR signs it in); "
    + "ok: GrantTap accepts the sign-in (checkedAt null: saved, not confirmed yet); revoked: GrantTap no longer accepts "
    + "it, connect shows a new QR whose scan signs it in again; seat_limit or no_subscription: signed in, but the "
    + "subscription does not cover this computer, so GrantTap's relay refuses it; unreachable: the account service has "
    + "not answered for about 30 seconds"),
  reason: z.string().describe("One sentence for a person, the account service's own when it gave one"),
  checkedAt: z.number().nullable().describe("When the account service last answered for this computer's sign-in; null: not yet"),
  answeredBy: z.enum(["monitor", "service", "chat"]).nullable().describe("Which GrantTap process on this computer answers "
    + "phones signing in with the account: the background helper, the MCP service, or a chat's MCP server; null: none "
    + "runs, so a phone cannot link this computer by itself"),
  automatic: z.boolean().describe("True while this computer is signed in to an automatic account: GrantTap made it "
    + "with no passkey and no login. sign_in adds one, or moves this computer into an account the person already has"),
}).describe("This computer's sign-in to a GrantTap account. Scanning its pairing QR with GrantTap signs it in, with no "
  + "passkey. While it is ok, a phone signed in to the same account also links this computer by itself");

/** The account-link state with whether the account is automatic (no passkey, no login). */
export type AccountNow = AccountLinkStatus & { automatic: boolean };
export type AccountLinkSnapshot = AccountNow & { answeredBy: "monitor" | "service" | "chat" | null };

/** The state now, and `automatic` only while this computer is signed in. */
export function accountLinkNow(): AccountNow {
  const status = accountLinkStatus();
  return { ...status, automatic: !needsSignIn(status) && loadAccountLink()?.automatic === true };
}

/** `accountLink` for status views, and the compatible `accountLinkSaved` (true only while the sign-in is ok). */
export function accountLinkSnapshot(now = Date.now()): { accountLinkSaved: boolean; accountLink: AccountLinkSnapshot } {
  const status = accountLinkNow();
  return { accountLinkSaved: status.state === "ok",
    accountLink: { ...status, answeredBy: activeAccountPoller(now)?.role ?? null } };
}

/** How a paired computer on GrantTap's relay signs in: a new QR, scanned with GrantTap. */
export const SIGN_IN_HOW = "show a new QR: call connect (or run `granttap phone reconnect` in Terminal, or tap Show a QR "
  + "on the GrantTap card) and have the person scan it with GrantTap on the phone";
export const MANAGED_COMPUTERS = "https://granttap.com/account#managed-computers";

/** What the subscription needs, in the words the card and the tools share. */
export function coverageHelp(status: AccountLinkStatus): string {
  return status.state === "seat_limit"
    ? `Every computer place on the plan is in use: turn another computer off under Managed computers (${MANAGED_COMPUTERS}) `
      + "or choose a larger plan in GrantTap → Subscription."
    : `Subscribe in GrantTap → Subscription on the iPhone, or turn this computer on under Managed computers (${MANAGED_COMPUTERS}).`;
}

const AUTOMATIC_UNCOVERED = "This computer is signed in to an automatic GrantTap account (no passkey or login yet), and "
  + "that account has no subscription. Show a new QR (reconnect, after the person confirms, or `granttap phone reconnect` "
  + "in Terminal) and have the person scan it with GrantTap on a phone signed in to their subscribed account: the scan "
  + "moves this computer there. Or subscribe in GrantTap → Subscription on a phone in this account.";

/**
 * The sentence a tool says when this computer's account is why nothing reaches the phone, or null when the
 * account is fine. `managedRelay`: this computer is paired on GrantTap's relay, the only one that asks for an
 * account; a computer on its own relay, or not paired yet, has no account problem (its QR signs it in).
 */
export function accountProblem(status: AccountLinkStatus & { automatic?: boolean }, managedRelay: boolean): string | null {
  if (!managedRelay) return null;
  if (status.state === "revoked") {
    return `GrantTap signed this computer out of its account (${status.reason.replace(/\.$/, "")}). Sign it in again: `
      + `${SIGN_IN_HOW}; the scan signs it in.`;
  }
  if (status.state === "none") {
    return "This computer is not signed in to a GrantTap account yet, so it cannot use GrantTap's relay. Sign it in: "
      + `${SIGN_IN_HOW}; the scan signs it in, with no passkey.`;
  }
  if (status.state === "no_subscription" && status.automatic === true) return AUTOMATIC_UNCOVERED;
  if (notCovered(status)) {
    return `This computer is signed in, but not covered by your GrantTap subscription (${status.reason.replace(/\.$/, "")}). `
      + coverageHelp(status);
  }
  return null;
}

/** One line for a tool's text: what the account says about this computer. */
export function accountLine(status: AccountLinkSnapshot, managedRelay: boolean, paired = true): string {
  const problem = accountProblem(status, managedRelay && paired);
  if (problem) return `Account: ${problem}`;
  if (needsSignIn(status)) {
    return managedRelay
      ? "Account: not signed in yet; scanning this computer's pairing QR with GrantTap signs it in, with no passkey."
      : "Account: not signed in; this computer's own relay needs no GrantTap account.";
  }
  if (status.state === "unreachable") return `Account: signed in, but GrantTap's account service has not answered: ${status.reason}`;
  const checked = status.checkedAt === null ? " (not confirmed yet)" : "";
  if (status.automatic) {
    return `Account: signed in automatically${checked}: an automatic GrantTap account with no passkey or login yet `
      + "(sign_in adds one, or moves this computer into an account the person already has). A phone signed in to the "
      + "same account links this computer by itself.";
  }
  return `Account: signed in${checked}; a phone signed in to the same account links this computer by itself.`;
}

/**
 * The `GrantTap account` line of `granttap status` and `granttap setup`: the state and, when something is
 * wrong, the command that fixes it.
 */
export function accountStateLine(status: AccountNow, paired: boolean, managedRelay: boolean): string {
  const scan = `show a QR with granttap phone ${paired ? "reconnect" : "add"} and scan it with GrantTap`;
  const ownRelay = " (this computer's own relay needs no account)";
  switch (status.state) {
    case "ok": return `${status.automatic ? "Signed in automatically, no passkey or login yet (optional: granttap sign-in)"
      : "Signed in"}${status.checkedAt === null ? " (not confirmed yet)" : ""}`;
    case "none": return managedRelay ? `Not signed in — ${scan}` : `Not signed in${ownRelay}`;
    case "revoked": return managedRelay ? `Signed out by GrantTap — ${scan}` : `Signed out by GrantTap${ownRelay}`;
    case "unreachable": return "Signed in; account service not answering";
    default: return `Not covered: ${status.reason}`;
  }
}

/** True when this computer's relay is GrantTap's, which asks for a GrantTap account (the pairing QR's scan gives one). */
export function thisComputerUsesManagedRelay(): boolean {
  try {
    if (isMachineConfigured()) {
      return usesManagedRelay(applyNetworkRoute(loadConfig(readOnlyMachineConfigPath())).relayUrl);
    }
    return readNetworkSettings().mode === "managed" && usesManagedRelay(process.env.GRANTTAP_TEST_RELAY_URL ?? DEFAULT_RELAY_URL);
  } catch { return true; }
}
