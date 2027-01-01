import { createHash } from "node:crypto";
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
async function admit(config: Pick<PeerConfig, "myPublicKey" | "room">, request: typeof fetch,
  account: NonNullable<ReturnType<typeof loadAccountLink>>): Promise<{ ticket: string; expiresAt: number }> {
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
  if (typeof body.ticket !== "string" || !body.ticket || body.ticket.length > 2_048 || /[^!-~]/.test(body.ticket)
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
      const lease = await roomTicket(config, request, true);
      expiresAt = lease.expiresAt;
      return { "X-GrantTap-Admission": lease.ticket };
    } };
}

/** True when this computer's relay needs a GrantTap account sign-in (GrantTap's managed relay). */
export function usesManagedRelay(relayUrl: string): boolean {
  try {
    const url = new URL(relayUrl);
    return url.protocol === "wss:" && url.origin === "wss://relay.granttap.com" && !url.username && !url.password;
  } catch { return false; }
}

type Room = Pick<PeerConfig, "room"> & Partial<Pick<PeerConfig, "role" | "myPublicKey" | "pushAuth">>;
type Lease = Awaited<ReturnType<typeof admit>>;
type Entry = { startedAt: number; lease: Promise<Lease>; until?: number };
const tickets = new WeakMap<typeof fetch, Map<string, Entry>>();

function scopeOf(config: Room, account: NonNullable<ReturnType<typeof loadAccountLink>>): string {
  return createHash("sha256").update(JSON.stringify([admissionOrigin(), account.accountId, account.machineId,
    account.machineToken, config.room, config.myPublicKey])).digest("hex");
}

/** Concurrent requests share an in-flight check. Socket upgrades never reuse a completed check. */
async function roomTicket(config: Room, request: typeof fetch, socket = false) {
  const account = loadAccountLink();
  if (!account) throw new AccountAdmissionError("none", SIGN_IN_FIRST);
  if (!config.myPublicKey || config.role !== "machine") throw new Error(UNVERIFIED);
  const key = scopeOf(config, account);
  const entries = tickets.get(request) ?? new Map<string, Entry>();
  tickets.set(request, entries);
  const now = Date.now();
  let entry = entries.get(key);
  if (!entry || now < entry.startedAt || (entry.until !== undefined && (socket || now >= entry.until))) {
    entries.delete(key);
    if (entries.size >= 16) entries.delete(entries.keys().next().value!);
    const lease = admit({ room: config.room, myPublicKey: config.myPublicKey }, request, account);
    entry = { startedAt: now, lease };
    entries.set(key, entry);
  }
  const invalidate = () => { if (entries.get(key) === entry) entries.delete(key); };
  const lease = await entry.lease.catch(error => {
    // A burst of address lookups must not turn a single outage into repeated account checks.
    entry.until ??= Date.now() + (error instanceof AccountAdmissionError ? 30_000 : 5_000);
    throw error;
  });
  try {
    const current = loadAccountLink();
    if (!current || scopeOf(config, current) !== key || lease.expiresAt <= Date.now()) throw new Error(UNVERIFIED);
    // A clock reset or cache eviction can supersede an in-flight account check.
    if (entries.get(key) !== entry) throw new Error(UNVERIFIED);
    const margin = Math.min(30_000, (lease.expiresAt - entry.startedAt) / 3);
    entry.until = Math.min(entry.startedAt + 240_000, lease.expiresAt - margin);
    return { ...lease, invalidateIfStale: () => { if (Date.now() - entry.startedAt >= 30_000) invalidate(); } };
  } catch (error) { invalidate(); throw error; }
}

/** A delegated writer carries public source identity, never a copy of the machine configuration. */
export type WriterSource = Pick<PeerConfig, "room" | "role" | "myPublicKey">;

/** Signed address discovery, and the line on which a device's sealed addresses arrive, are the only hosted operations. */
function directoryRequest(url: URL, method: string, config: Room, headers: Headers): boolean {
  if (url.origin !== "https://relay.granttap.com" || url.username || url.password || url.hash) return false;
  const owned = /^[a-f0-9]{64}$/.test(config.pushAuth ?? "") && headers.get("authorization") === "Bearer " + config.pushAuth
    && !headers.has("X-GrantTap-Source-Room") && /^[a-f0-9]{16,64}$/.test(config.room);
  if (!owned) return false;
  if (url.pathname === "/endpoint/calls") return method === "GET" && url.search === "?room=" + config.room;
  if (url.pathname !== "/endpoint" || !["GET", "PUT", "DELETE"].includes(method)) return false;
  const recipient = url.searchParams.get("recipient");
  if (!recipient || !/^[a-f0-9]{64}$/.test(recipient)) return false;
  const room = "room=" + config.room, peer = "recipient=" + recipient;
  return url.search === "?" + room + "&" + peer || url.search === "?" + peer + "&" + room;
}

/** Refuse obsolete queue, push and Mesh destinations before requesting a lease or contacting the relay. */
export function admittedRoomFetch(config: Room, request: typeof fetch = fetch, source?: WriterSource): typeof fetch {
  return async (input, init) => {
    const original = typeof input === "string" || input instanceof URL ? undefined : input;
    const url = new URL(original ? original.url : String(input));
    if (url.hostname.replace(/\.+$/, "") !== "relay.granttap.com") {
      return request(input, { ...init, redirect: "error" });
    }
    const method = (init?.method ?? original?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers ?? original?.headers);
    if (source || !directoryRequest(url, method, config, headers)) {
      throw new Error("The GrantTap directory only accepts authenticated address discovery.");
    }
    const lease = await roomTicket(config, request);
    if (!directoryRequest(url, method, config, headers)) throw new Error(UNVERIFIED);
    headers.set("X-GrantTap-Admission", lease.ticket);
    const response = await request(original ?? url, { ...init, method, headers, redirect: "error" });
    // A 403 can deny one address. Rechecking the account cannot lift it.
    if (response.status === 401) lease.invalidateIfStale();
    return response;
  };
}
