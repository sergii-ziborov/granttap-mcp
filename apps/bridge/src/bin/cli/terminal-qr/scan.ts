import { awaitQrScan, type AwaitQrScanOptions, type QrScan, type QrScanTarget } from "../../../account-pairing";
import { loadAccountLink } from "../../../account-recovery/link";
import type { OneTimePairing } from "../../../pairing";

/** What the person sees after a terminal QR, and the command's exit code. */
export type ScanReport = { lines: string[]; code: number };
export type ScanContext = {
  /** The QR's account step (`OneTimePairing.account`): whether its scan could sign in. */
  account: OneTimePairing["account"];
  /** The command that shows another QR. */
  again: string;
  /** Ctrl+C stopped the wait. */
  stopped: boolean;
  /** The QR's lifetime ran out. */
  expired: boolean;
  /** This computer's account is automatic (no passkey, no login) after the scan. */
  automatic: boolean;
};
export type ScanWait = Omit<ScanContext, "stopped" | "expired" | "automatic"> & {
  write: (text: string) => void;
  signal?: AbortSignal;
  /** For tests: the scan wait (`awaitQrScan`) and the clock. */
  wait?: (target: QrScanTarget, options: AwaitQrScanOptions) => Promise<QrScan>;
  now?: () => number;
};

/** Exit code for a wait the person stopped with Ctrl+C, as a shell reports an interrupt. */
export const STOPPED_CODE = 130;

const OPTIONAL_SIGN_IN = "This computer's GrantTap account is automatic, with no passkey or login yet. Optional: "
  + "granttap sign-in adds one, or moves this computer into an account you already have.";
export const GRANT_OUTCOME_UNKNOWN = "The phone scanned the QR and is paired. If GrantTap on the phone now shows it is "
  + "signed in to this computer's GrantTap account, the scan signed it in. An older GrantTap, or a phone signed in to "
  + "another account that has a passkey or login, leaves both accounts as they were; granttap status shows this "
  + "computer's account.";

/** What a scan did, in a few lines: who signed in to whose account, or why nothing came. */
export function scanReport(scan: QrScan, context: ScanContext): ScanReport {
  if (!scan.scanned) {
    if (context.stopped) {
      return { code: STOPPED_CODE, lines: ["Stopped waiting. The QR still works until it expires; a phone that scans it "
        + "pairs as usual."] };
    }
    if (context.expired) return { code: 1, lines: [`The QR expired before a phone scanned it. Run ${context.again} for a new one.`] };
    return { code: 0, lines: ["This computer cannot tell whether a phone scanned the QR. If GrantTap on the phone shows "
      + "this computer, nothing else is needed."] };
  }
  if (scan.moved) return { code: 0, lines: ["Signed in to the phone's GrantTap account."] };
  if (context.account.grant) {
    // This computer sees the scan and its own account, not what the phone did with the grant: say only that.
    return { code: 0, lines: [GRANT_OUTCOME_UNKNOWN, ...(context.automatic ? [OPTIONAL_SIGN_IN] : [])] };
  }
  if (context.account.state === "unavailable") {
    const why = context.account.reason ? ` ${context.account.reason}` : " GrantTap's account service could not be reached.";
    return { code: 0, lines: [`The phone scanned the QR and is paired, but the QR carried no GrantTap sign-in.${why} `
      + `Run ${context.again} later and scan again, or run granttap sign-in, to sign this computer in.`] };
  }
  return { code: 0, lines: ["The phone scanned the QR and is paired."] };
}

/** After a scan, how long a terminal waits for this computer's automatic account to move: short, the scan is reported first. */
export const CLI_FOLLOW_MS = 20_000;

/**
 * After a terminal QR: wait for the scan (the mailbox claim, up to the QR's lifetime; `signal` is Ctrl+C) and
 * for this computer's account to settle, then say what happened. Returns the exit code.
 */
export async function waitForQrScan(pairing: Pick<OneTimePairing, "httpBase" | "mailboxId">, expiresAt: number,
  options: ScanWait): Promise<number> {
  const now = options.now ?? Date.now;
  options.write("Waiting for the scan (up to 15 minutes; Ctrl+C stops waiting)…\n");
  // Only a QR with an account grant can move this computer's account; an own relay's QR never asks GrantTap.
  const scan = await (options.wait ?? awaitQrScan)({ httpBase: pairing.httpBase, mailboxId: pairing.mailboxId, expiresAt },
    { signal: options.signal, follow: options.account.grant, followMs: CLI_FOLLOW_MS,
      onScanned: () => options.write("Scanned.\n") });
  const report = scanReport(scan, { account: options.account, again: options.again,
    stopped: options.signal?.aborted === true, expired: now() >= expiresAt,
    automatic: loadAccountLink()?.automatic === true });
  options.write(`${report.lines.join("\n")}\n`);
  return report.code;
}
