import type { ComputerAccount } from "../../../account-pairing";
import { CODEX_TRUST_INSTRUCTION, type InstallResult } from "../../../install";

/**
 * What `granttap setup` did about pairing: `paired` (a QR was shown), `failed` (no QR could be made),
 * `needs-scan` (paired on GrantTap's relay without a working sign-in: it got an automatic account, or none
 * could be made, and a new QR scanned with GrantTap signs it in), or null (nothing to do, or no terminal).
 */
export type SetupPairing = "paired" | "failed" | "needs-scan" | null;

export type SetupPairingDeps = {
  paired: boolean;
  /** Not signed in, or signed out by GrantTap. */
  needsSignIn: boolean;
  /** A person is at an interactive terminal that may show a QR. */
  interactive: boolean;
  /** `ensureComputerAccount`: keep a working sign-in or make an automatic account. */
  ensure: () => Promise<Pick<ComputerAccount, "state">>;
  /** Make the pairing QR and print it; throws when no QR could be made. */
  showQr: () => Promise<void>;
};

/**
 * QR first: an unpaired computer gets the QR whether it is signed in or not, since the scan pairs the phone
 * and signs in. A paired computer without a working sign-in is never left without an account; the reconnect
 * QR's scan then signs it in (or moves it into the phone's account).
 */
export async function setupPairing(deps: SetupPairingDeps): Promise<SetupPairing> {
  if (deps.paired) {
    if (!deps.needsSignIn) return null;
    const account = await deps.ensure();
    return account.state === "skipped" ? null : "needs-scan";
  }
  if (!deps.interactive) return null;
  try {
    await deps.showQr();
    return "paired";
  } catch {
    return "failed";
  }
}

/**
 * Pairing first, then the background helper. The QR writes the pairing without touching the helper, so a helper
 * started before it would begin with nothing to run, and a Linux service could give up before the pairing came.
 * A pairing step that throws still leaves the helper installed.
 */
export async function pairThenInstallHelper<T>(pair: () => Promise<SetupPairing>, install: () => T):
  Promise<{ pairing: SetupPairing; helper: T }> {
  const pairing = await pair().catch((error: unknown) => { install(); throw error; });
  return { pairing, helper: install() };
}

/** Why the background helper could not be installed: without it GrantTap does not start with this computer. */
export function helperNote(helper: InstallResult): string[] {
  return helper.status === "manual"
    ? [`Background helper not installed, so GrantTap will not start by itself when you sign in to this computer: ${helper.detail}`]
    : [];
}

export type SetupState = { paired: boolean; pairing: SetupPairing; codex: boolean; cursor: boolean; codexReady: boolean };

/** The one exact next action setup ends with. */
export function setupNextStep(state: SetupState): string {
  if (state.pairing === "needs-scan") {
    return "Next: run granttap phone reconnect and scan the QR with GrantTap on your iPhone; the scan signs this computer in. "
      + "With a GrantTap app that has no QR sign-in yet, run granttap sign-in instead.";
  }
  if (state.paired && state.codex) {
    return state.codexReady ? "Codex confirmed both GrantTap hooks are trusted and enabled."
      : `Next: review GrantTap hooks in GrantTap Settings → This Mac → Codex hooks, or ${CODEX_TRUST_INSTRUCTION}`;
  }
  if (state.paired && state.cursor) {
    return "Next: keep the GrantTap plugin. Pair and change settings in the GrantTap app, not Cursor MCP settings.";
  }
  if (!state.paired) {
    return "Next: run granttap phone add in a terminal, or use Add a phone on the GrantTap connection card in your coding "
      + "app, and scan the QR with GrantTap; the scan pairs the phone and signs in.";
  }
  return "Ready. Continue from GrantTap on your controller device.";
}
