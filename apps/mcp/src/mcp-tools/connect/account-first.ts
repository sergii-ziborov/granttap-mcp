import QRCode from "qrcode";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  createOneTimePairing, DEFAULT_RELAY, PAIRING_CODE_TTL_MINUTES, type OneTimePairing,
} from "../../../../bridge/src/pairing";
import { accountLinkStatus, needsSignIn } from "../../../../bridge/src/account-link-state";
import { isMachineConfigured, phoneSummary } from "../../status/pairing-status";
import type { ConnectionState } from "../../connection-center/state";
import { onAccountSignedIn, startPasskeyAccountLink } from "../../connection-center/passkey";
import { chatStatusLine, type CallingChat } from "../../status/chat-status";
import { accountLine, thisComputerUsesManagedRelay } from "../../status/account-status";
import { resetRelay, relay } from "./relay";

export type ConnectOptions = { issue?: boolean; replace?: boolean; addController?: boolean };
/** What a QR made in this call did about this computer's account (`OneTimePairing.account`). */
type QrAccount = OneTimePairing["account"];
/** What a tool's text adds to the connection state: the optional sign-in page, or the QR just made. */
export type ResultExtras = { passkeyUrl?: string; qr?: QrAccount };

const QR_FAILED = "GrantTap could not create the pairing code. Check the relay and try again. Your existing pairing "
  + "is retained if the relay rejects the request.";
const SIGN_IN_FAILED = "GrantTap could not start the sign-in. Check that granttap.com is reachable and try again.";

const failure = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });

// A computer signed in again starts this process's relay link with the new sign-in; the monitor's retries by itself.
onAccountSignedIn(() => { if (isMachineConfigured()) { resetRelay(); void relay(); } });

async function issueQr(state: ConnectionState, options: ConnectOptions): Promise<QrAccount> {
  const startedAt = Date.now();
  const pairing = await createOneTimePairing(process.env.GRANTTAP_TEST_RELAY_URL ?? DEFAULT_RELAY, {
    replace: options.replace === true,
    addController: options.addController === true,
  });
  const png = await QRCode.toBuffer(pairing.qrPayload, { type: "png", width: 900, margin: 4, errorCorrectionLevel: "L" });
  state.remember({
    room: pairing.machineCfg.room,
    expiresAt: startedAt + PAIRING_CODE_TTL_MINUTES * 60_000,
    pairingUri: pairing.qrPayload,
    qrDataUrl: `data:image/png;base64,${png.toString("base64")}`,
    peerPublicKey: pairing.phoneCfg.myPublicKey,
    signsIn: pairing.account.grant,
    // Making the QR also installs the background helper; when it cannot, the card and the text say why.
    ...(pairing.monitor?.status === "manual" ? { helperProblem: pairing.monitor.detail } : {}),
  });
  resetRelay();
  void relay();
  return pairing.account;
}

/**
 * True when the QR just made cannot sign this computer in and nothing else has: on GrantTap's relay, no grant
 * (the account service is older, rate limited or unreachable) and no working sign-in. The sign-in page is then
 * the way in, as it was before QR sign-in.
 */
function qrLeavesSignedOut(qr: QrAccount): boolean {
  return qr.state !== "skipped" && !qr.grant && needsSignIn(accountLinkStatus());
}

/** A QR on the card, and what it did about this computer's account; the sign-in page too when the QR cannot sign in. */
async function qrResult(state: ConnectionState, options: ConnectOptions): Promise<CallToolResult> {
  let qr: QrAccount;
  try {
    qr = await issueQr(state, options);
  } catch {
    return failure(QR_FAILED);
  }
  const passkeyUrl = qrLeavesSignedOut(qr) ? await startPasskeyAccountLink().catch(() => undefined) : undefined;
  const result = connectionResult(state, undefined, { qr, passkeyUrl });
  return passkeyUrl ? withPasskeyUrl(result, passkeyUrl) : result;
}

/**
 * QR first. The QR's scan pairs the phone and signs in, so an unpaired computer gets one whether it is signed
 * in or not. A paired computer on GrantTap's relay that is not signed in, or was signed out, gets a reconnect
 * QR. Before either QR `createOneTimePairing` makes an automatic account for a computer that has no working
 * sign-in on GrantTap's relay. A paired computer that is signed in, or on its own relay, gets the card.
 * `reconnect` (issue) always makes a QR.
 */
export async function connect(state: ConnectionState, options: ConnectOptions = {}): Promise<CallToolResult> {
  if (options.issue || options.replace) return qrResult(state, options);
  if (!isMachineConfigured()) return qrResult(state, {});
  if (needsSignIn(accountLinkStatus()) && thisComputerUsesManagedRelay()) return qrResult(state, {});
  void relay();
  return connectionResult(state);
}

/** `sign_in`: the optional granttap.com page to add a passkey or login, or join an existing account. */
export async function signIn(state: ConnectionState): Promise<CallToolResult> {
  try {
    const passkeyUrl = await startPasskeyAccountLink();
    return withPasskeyUrl(connectionResult(state, undefined, { passkeyUrl }), passkeyUrl);
  } catch {
    return failure(SIGN_IN_FAILED);
  }
}

function withPasskeyUrl(result: CallToolResult, passkeyUrl: string): CallToolResult {
  const meta = result._meta?.granttap;
  const granttap = meta && typeof meta === "object" ? meta : {};
  return { ...result, structuredContent: { ...result.structuredContent, passkeyUrl },
    _meta: { ...result._meta, granttap: { ...granttap, passkeyUrl } } };
}

const PASSKEY_PAGE = (url: string) => `Optional sign-in page: give the person ${url} (one use, valid 15 minutes; also on `
  + "the GrantTap card). There they give this computer's automatic GrantTap account its first passkey or login, or sign "
  + "this computer in to an account they already have (its automatic account goes along when it holds nothing but this computer; otherwise this computer moves alone). The passkey or password "
  + "is entered only on that page, never in chat.";
const SIGN_IN_NOW = (url: string) => ` To sign this computer in now, give the person ${url} (one use, valid 15 minutes; `
  + "also on the GrantTap card): there they sign in with their GrantTap passkey or login, entered only on that page, "
  + "never in chat.";
const SCAN = "Use the GrantTap card: the person scans its QR with GrantTap on the phone (Devices → Add a device (Scan QR)).";
const SCAN_SIGNS_IN = " The scan pairs the phone and, with a GrantTap app that has QR sign-in, signs in with no passkey: "
  + "this computer joins the phone's GrantTap account, or the phone joins this computer's. With an older GrantTap app "
  + "the scan only pairs; sign_in then signs this computer in. Show the QR only to the person at this computer.";
const PAIRED = "The GrantTap card shows the saved pairing room on this computer and last confirmed activity. Add another phone "
  + "to start a new enrollment attempt. A Mesh link shares Mesh only.";
const HELPER = (detail: string) => `Background helper not installed, so GrantTap will not start by itself when the person `
  + `signs in to this computer: ${detail} To fix it, the person runs npm install -g granttap-mcp and then granttap setup `
  + "in a terminal on this computer (also on the GrantTap card).";

/** What the person does with the QR on the card, what its scan does about the account, and the page when it cannot. */
function scanStep(managed: boolean, qr: QrAccount | undefined, passkeyUrl: string | undefined): string {
  const page = passkeyUrl ? SIGN_IN_NOW(passkeyUrl) : "";
  if (qr?.state === "unavailable") {
    const why = qr.reason ?? "GrantTap's account service could not be reached.";
    return `${SCAN} This QR pairs the phone but carries no account sign-in: ${why}`
      + (page || " A new QR later (reconnect, after the person confirms) can sign in, or sign_in signs this computer in.");
  }
  if (qr ? qr.state === "skipped" || !qr.grant : !managed) {
    return `${SCAN} The scan pairs the phone${managed ? "" : "; this computer's relay needs no GrantTap account"}.${page}`;
  }
  const made = qr?.state === "created"
    ? " This computer had no GrantTap account, so GrantTap made an automatic one for it (no passkey)." : "";
  return `${SCAN}${SCAN_SIGNS_IN}${made}`;
}

function instructions(status: string, signedIn: boolean, managed: boolean, extras: ResultExtras): string {
  if (extras.qr && status === "pairing") return scanStep(managed, extras.qr, extras.passkeyUrl);
  if (extras.passkeyUrl) return PASSKEY_PAGE(extras.passkeyUrl);
  if (status === "pairing") return scanStep(managed, extras.qr, undefined);
  if (status === "expired") return "The card QR expired. Tap Create a new QR on the card and confirm.";
  if (status === "disconnected") {
    return "Call connect: it shows a one-time QR on the GrantTap card; scanning it with GrantTap pairs the phone"
      + `${managed ? " and, with a GrantTap app that has QR sign-in, signs this computer in, with no passkey" : ""}.`;
  }
  if (!signedIn && managed) {
    return "Call connect: it gives this computer an automatic GrantTap account and shows a new QR on the card; scanning "
      + "it with a GrantTap app that has QR sign-in signs this computer in (with an older app, sign_in does). "
      + PAIRED;
  }
  return PAIRED;
}

export function connectionResult(state: ConnectionState, caller?: CallingChat, extras: ResultExtras = {}): CallToolResult {
  const snapshot = caller ? state.snapshot(Date.now(), caller) : state.snapshot();
  const { status, computer, relay, version, relayStatus, runtimeUpdates, phones, pendingUpdate, chat, accountLink,
    backgroundHelper } = snapshot.structuredContent;
  const managed = thisComputerUsesManagedRelay();
  const details = [
    accountLine(accountLink, managed, status !== "disconnected"),
    phoneSummary(phones),
    pendingUpdate ? `Runtime ${pendingUpdate.version} is waiting: ${pendingUpdate.detail}` : undefined,
    chatStatusLine(chat),
    backgroundHelper ? HELPER(backgroundHelper) : undefined,
  ].filter(Boolean).join("\n");
  return {
    ...snapshot,
    content: [{ type: "text", text: `GrantTap: ${status}. Computer: ${computer}. MCP ${version}. Relay: `
      + `${relay || "not configured"} (${relayStatus}). Automatic runtime updates: ${runtimeUpdates.enabled ? "on" : "off"}.\n`
      + `${details ? `${details}\n` : ""}${instructions(status, !needsSignIn(accountLink), managed, extras)}` }],
  };
}
