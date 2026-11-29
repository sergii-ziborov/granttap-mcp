/**
 * The coding-app browser talks only to granttap.com.
 * This helper publishes the public consent snapshot there. A QR scan — a
 * phone marked seen — is the Approve. Deny stays a website action.
 * Consent snapshots contain no pairing keys; account recovery sends only a
 * sealed phone half through a separate short-lived mailbox.
 */
import { PENDING_TTL_MS } from "./pending";
import type { ConnectSnapshot } from "../session/connect-snapshot";
import { loadAccountLink, saveAccountLink } from "../../../../bridge/src/account-recovery/link";
import { accountServiceOrigin } from "../../../../bridge/src/account-link-state/origin";
import { followAccountMove } from "../../../../bridge/src/account-pairing";

export type ConnectDecision = "approve" | "deny" | "passkey";
export type ConsentMethod = "phone" | "passkey";

export type ConnectRow = ConnectSnapshot & {
  decision?: ConnectDecision;
  redirectUrl?: string;
  error?: string;
  accountId?: string;
  machineId?: string;
  machineToken?: string;
};

function headers(secret?: string, json = false): Record<string, string> {
  return { accept: "application/json", ...(json ? { "content-type": "application/json" } : {}),
    ...(secret ? { authorization: `Bearer ${secret}` } : {}) };
}

/**
 * A passkey decision from granttap.com/connect. With a machine token the page registered this computer: the
 * token is saved. Without one the page kept this computer's machine and token, and either added the
 * passkey to its account or merged or moved it into the passkey's account: that is accepted only when the
 * machine is the saved one and an identity check with the saved token (which follows a move) names the
 * row's account.
 */
export async function acceptAccountLink(row: ConnectRow, origin: string, request: typeof fetch = fetch): Promise<void> {
  if (row.decision !== "passkey" || !row.accountId || !row.machineId) {
    throw new Error("The passkey did not sign this computer in to an account.");
  }
  if (row.machineToken) {
    if (!saveAccountLink({ accountId: row.accountId, machineId: row.machineId,
      machineToken: row.machineToken })) throw new Error("Account link could not be saved.");
    return;
  }
  const existing = loadAccountLink();
  if (!existing || existing.machineId !== row.machineId) {
    throw new Error("This computer is not signed in to that account.");
  }
  const followed = await followAccountMove({ origin, request });
  if (followed.accountId !== row.accountId) throw new Error("This computer is not signed in to that account.");
}

const watchers = new Map<string, AbortController>();

/** The same account-service origin every GrantTap process uses (`account-link-state/origin.ts`). */
export const websiteOrigin = accountServiceOrigin;

/**
 * granttap.com/connect acts on the computer a request names (merge, move, add a first passkey or login) only when
 * the request proves that computer: its own machine token in `X-GrantTap-Machine`, sent only over https and only
 * for the machine this computer is signed in as.
 */
export function machineProof(origin: string, snapshot: ConnectSnapshot): Record<string, string> {
  const link = loadAccountLink();
  if (!link || !snapshot.machineId || snapshot.machineId !== link.machineId) return {};
  try {
    if (new URL(origin).protocol !== "https:") return {};
  } catch { return {}; }
  return { "x-granttap-machine": link.machineToken };
}

export async function publishConnectRequest(
  origin: string,
  requestId: string,
  snapshot: ConnectSnapshot,
  requestSecret?: string,
): Promise<void> {
  const response = await fetch(`${origin}/api/connect/requests/${requestId}`, {
    method: "PUT",
    headers: { ...headers(requestSecret, true), ...machineProof(origin, snapshot) },
    body: JSON.stringify(snapshot),
    signal: AbortSignal.timeout(4_000),
  });
  if (!response.ok) {
    throw new Error(`GrantTap website rejected the connection request (${response.status}).`);
  }
}

/** Reauthenticate must land on granttap.com with a live row before the browser arrives. */
export async function publishConnectRequestRetry(
  origin: string,
  requestId: string,
  snapshot: ConnectSnapshot,
  attempts = 3,
  requestSecret?: string,
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await publishConnectRequest(origin, requestId, snapshot, requestSecret);
      return true;
    } catch {
      if (attempt + 1 < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }
  return false;
}

export async function readConnectRequest(
  origin: string,
  requestId: string,
  requestSecret?: string,
): Promise<ConnectRow | undefined> {
  const response = await fetch(`${origin}/api/connect/requests/${requestId}`, {
    headers: headers(requestSecret),
    signal: AbortSignal.timeout(4_000),
  });
  if (response.status === 404) return undefined;
  if (!response.ok) {
    throw new Error(`GrantTap website request read failed (${response.status}).`);
  }
  return await response.json() as ConnectRow;
}

export async function publishConnectRedirect(
  origin: string,
  requestId: string,
  redirectUrl: string,
): Promise<void> {
  const response = await fetch(`${origin}/api/connect/requests/${requestId}/redirect`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ redirectUrl }),
    signal: AbortSignal.timeout(4_000),
  });
  if (!response.ok) {
    throw new Error(`GrantTap website rejected the redirect (${response.status}).`);
  }
}

export async function publishConnectError(
  origin: string,
  requestId: string,
  error: string,
  requestSecret?: string,
): Promise<void> {
  await fetch(`${origin}/api/connect/requests/${requestId}`, {
    method: "PUT",
    headers: headers(requestSecret, true),
    body: JSON.stringify({ error: error.slice(0, 300) }),
    signal: AbortSignal.timeout(4_000),
  }).catch(() => {});
}

export function watchConnectDecision(
  origin: string,
  requestId: string,
  snapshot: ConnectSnapshot | (() => ConnectSnapshot),
  complete: (approve: boolean, method: ConsentMethod) => { redirectUrl: string },
  options: { pollMs?: number; requestSecret?: string; onRedirected?: () => void } = {},
): void {
  const current = (): ConnectSnapshot => (typeof snapshot === "function" ? snapshot() : snapshot);
  const pollMs = options.pollMs ?? 3_000;
  watchers.get(requestId)?.abort();
  const ac = new AbortController();
  watchers.set(requestId, ac);
  void (async () => {
    const deadline = Date.now() + PENDING_TTL_MS;
    let lastBody = "";
    while (!ac.signal.aborted && Date.now() < deadline) {
      try {
        const live = current();
        const row = await readConnectRequest(origin, requestId, options.requestSecret);
        if (row?.decision === "approve" || row?.decision === "deny" || row?.decision === "passkey") {
          try {
            if (row.decision === "passkey") await acceptAccountLink(row, origin);
            const { redirectUrl } = complete(row.decision !== "deny",
              row.decision === "passkey" ? "passkey" : "phone");
            await publishConnectRedirect(origin, requestId, redirectUrl);
            try { options.onRedirected?.(); } catch { /* the decision is already published */ }
            return;
          } catch (error) {
            await publishConnectError(
              origin,
              requestId,
              error instanceof Error ? error.message : String(error),
              options.requestSecret,
            );
            // A failed publish used to stop the watcher after deleting the
            // pending id. Approve then sat on "Waiting for this computer".
          }
        }
        const body = JSON.stringify(live);
        if (!row || body !== lastBody) {
          await publishConnectRequest(origin, requestId, live, options.requestSecret);
          lastBody = body;
        }
      } catch {
        // Keep retrying until TTL. Scan or Deny finishes consent.
      }
      await sleep(pollMs, ac.signal);
    }
  })();
}

export function resetConnectWatchers(): void {
  for (const ac of watchers.values()) ac.abort();
  watchers.clear();
}

/** The phone fetched the pairing mailbox, or a live heartbeat landed. That is consent. */
export function phoneScanApproves(snapshot: ConnectSnapshot): boolean {
  return snapshot.phones.some((phone) => phone.status === "seen");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}
