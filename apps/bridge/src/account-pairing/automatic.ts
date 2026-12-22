import { computerDisplayName } from "../../../../packages/core/computer-name";
import { accountLinkStatus, recordAccountCheck } from "../account-link-state";
import { loadAccountLink, saveAccountLink, type AccountLink } from "../account-recovery/link";
import type { PeerConfig } from "../../../../packages/core/relay-client";
import { DEFAULT_RELAY_URL, loadConfig, machineConfigPath } from "../config";
import { applyNetworkRoute, localRelayUrl, readNetworkSettings } from "../device-network/settings";
import { usesManagedRelay } from "../managed-admission";
import { jsonObject, requestSignal, say, secure, serviceOrigin, unanswered, type AccountServiceOptions } from "./service";

/**
 * This computer's GrantTap account before a QR is shown. `existing`: a sign-in is saved and GrantTap has not
 * signed it out. `created`: GrantTap just made an automatic account for it (no passkey, no password).
 * `unavailable`: it has none that works and none could be made (`reason` says why). `skipped`: the relay is
 * not GrantTap's, or there is no account service (tests), so no account is needed.
 */
export type ComputerAccount = {
  state: "existing" | "created" | "unavailable" | "skipped";
  link: AccountLink | null;
  reason?: string;
};
export type EnsureAccountOptions = AccountServiceOptions & { relayUrl?: string; name?: () => string };

const NOT_MANAGED = "This computer's relay is not GrantTap's, so it needs no GrantTap account.";
const NO_SERVICE = "No GrantTap account service is set for this process.";
export const CREATED_LINE = "this computer is signed in to a new automatic GrantTap account (no passkey); "
  + "scanning its QR with GrantTap moves it into the phone's account";

/**
 * The relay this computer connects to: the saved pairing's after the device network's routing (a direct or
 * self-hosted network replaces GrantTap's relay), or for a computer with no pairing yet GrantTap's only in
 * managed mode, as `thisComputerUsesManagedRelay` decides.
 */
function pairedRelay(): string {
  let saved: PeerConfig | null = null;
  try { saved = loadConfig(machineConfigPath()); } catch { /* not paired yet */ }
  const settings = readNetworkSettings();
  if (saved) return applyNetworkRoute(saved).relayUrl;
  if (settings.mode === "directLocal") return localRelayUrl(settings);
  return settings.mode === "managed" ? DEFAULT_RELAY_URL : settings.endpoint;
}

/** A saved sign-in GrantTap has not signed out: a QR keeps it instead of making another account. */
function usable(link: AccountLink | null): link is AccountLink {
  return link !== null && accountLinkStatus().state !== "revoked";
}

function unavailable(link: AccountLink | null, reason: string): ComputerAccount {
  say(`could not create an automatic GrantTap account for this computer: ${reason}`);
  return { state: "unavailable", link, reason };
}

/** `POST /api/account/machines/automatic`, then the machine credential saved exactly as any other sign-in. */
async function createAutomatic(origin: string, saved: AccountLink | null,
  options: EnsureAccountOptions): Promise<ComputerAccount> {
  if (!secure(origin)) return unavailable(saved, "GrantTap's account service must be reached over https.");
  let response: Response;
  try {
    response = await (options.request ?? fetch)(`${origin}/api/account/machines/automatic`, {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ name: (options.name ?? computerDisplayName)() }),
      signal: requestSignal(options.signal), redirect: "error",
    });
  } catch (error) { return unavailable(saved, `${unanswered(error)}.`); }
  if (response.status === 429) {
    return unavailable(saved, "GrantTap's account service is making no more accounts from this network for now; try again in a few minutes.");
  }
  if (response.status === 404) return unavailable(saved, "GrantTap's account service does not make automatic accounts yet.");
  if (response.status !== 201 && response.status !== 200) {
    return unavailable(saved, `GrantTap's account service answered ${response.status}.`);
  }
  const body = await jsonObject(response);
  const link = { accountId: body.accountId, machineId: body.machineId, machineToken: body.machineToken,
    automatic: true } as AccountLink;
  // Another GrantTap process may have signed this computer in while the request ran: that sign-in stays.
  const now = loadAccountLink();
  if (usable(now) && now.machineToken !== saved?.machineToken) return { state: "existing", link: now };
  if (!saveAccountLink(link)) return unavailable(saved, "GrantTap's account service sent an account this computer cannot use.");
  recordAccountCheck("sign-in", { kind: "valid" }, Date.now(), link);
  say(CREATED_LINE);
  return { state: "created", link: loadAccountLink() ?? link };
}

async function ensure(options: EnsureAccountOptions): Promise<ComputerAccount> {
  const saved = loadAccountLink();
  if (!usesManagedRelay(options.relayUrl ?? pairedRelay())) return { state: "skipped", link: saved, reason: NOT_MANAGED };
  const origin = serviceOrigin(options);
  if (!origin) return { state: "skipped", link: saved, reason: NO_SERVICE };
  if (usable(saved)) return { state: "existing", link: saved };
  // No sign-in, or one GrantTap signed out (401): a fresh automatic account, so the computer is never left without one.
  return createAutomatic(origin, saved, options);
}

/**
 * Make sure this computer has a GrantTap account before it shows a QR for GrantTap's relay: keep a working
 * sign-in, else create an automatic account for it. Never throws; a failure is `unavailable` and one log line.
 */
export async function ensureComputerAccount(options: EnsureAccountOptions = {}): Promise<ComputerAccount> {
  try {
    return await ensure(options);
  } catch (error) {
    let link: AccountLink | null = null;
    try { link = loadAccountLink(); } catch { /* unreadable: reported as no sign-in */ }
    return unavailable(link, `this computer's account could not be prepared (${error instanceof Error ? error.message : String(error)}).`);
  }
}
