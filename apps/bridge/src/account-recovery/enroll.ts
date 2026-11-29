import { computerDisplayName } from "../../../../packages/core/computer-name";
import { loadAccountLink, saveAccountLink, type AccountLink } from "./link";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OTHER_ACCOUNT = "This computer is signed in to a different GrantTap account. Remove it from that account first.";

type Enrolled = { accountId: string; machineId: string };
type Session = { accountToken: string; accountId: string; origin: string; request: typeof fetch };

/**
 * This computer is signed in to another account and the Mac app's session is account X:
 * `POST /machine/sign-in` moves it there with its own machine token (an automatic account is merged into X,
 * a credentialed one releases only this computer's place). The machine keeps its id and token. Null when the
 * machine token no longer works (401): the caller registers this computer in X instead. An account service
 * from before this endpoint (404) keeps the old refusal.
 */
async function signInElsewhere(existing: AccountLink, session: Session): Promise<Enrolled | null> {
  const response = await session.request(`${session.origin}/api/account/machine/sign-in`, {
    method: "POST", headers: { authorization: `Bearer ${existing.machineToken}`,
      "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ accountToken: session.accountToken }),
    signal: AbortSignal.timeout(8_000), redirect: "error",
  });
  if (response.status === 404) throw new Error(OTHER_ACCOUNT);
  if (response.status === 401) return null;
  if (response.status === 403) throw new Error("This account session cannot sign this computer in to its account.");
  if (!response.ok) throw new Error("Account machine is unavailable.");
  const moved = await response.json() as { accountId?: unknown; machineId?: unknown; automatic?: unknown };
  if (moved.accountId !== session.accountId || moved.machineId !== existing.machineId) {
    throw new Error("Account machine identity changed unexpectedly.");
  }
  if (!saveAccountLink({ ...existing, accountId: session.accountId,
    automatic: typeof moved.automatic === "boolean" ? moved.automatic : undefined })) {
    throw new Error("Account machine authorization could not be saved.");
  }
  process.stderr.write(`[account] this computer moved to GrantTap account ${session.accountId.slice(0, 8)}… `
    + "(signed in from the GrantTap app on this computer)\n");
  return { accountId: session.accountId, machineId: existing.machineId };
}

/** Native Mac app authorizes this MCP with its account session over protected loopback. */
export async function enrollMacAccount(accountToken: string, origin: string,
  request: typeof fetch = fetch,
  computerName: () => string = computerDisplayName): Promise<Enrolled> {
  if (!TOKEN.test(accountToken) || new URL(origin).protocol !== "https:") {
    throw new Error("Invalid account authorization.");
  }
  const headers = { authorization: `Bearer ${accountToken}`, accept: "application/json" };
  const response = await request(`${origin}/api/account/me`, {
    headers, signal: AbortSignal.timeout(8_000), redirect: "error",
  });
  if (!response.ok) throw new Error("Account passkey session was not accepted.");
  const me = await response.json() as { accountId?: string };
  if (!me.accountId || !UUID.test(me.accountId)) throw new Error("Invalid account identity.");
  const existing = loadAccountLink();
  if (existing && existing.accountId !== me.accountId) {
    const moved = await signInElsewhere(existing, { accountToken, accountId: me.accountId, origin, request });
    if (moved) return moved;
  } else if (existing) {
    const linked = await request(`${origin}/api/account/machine/identity`, {
      headers: { authorization: `Bearer ${existing.machineToken}` },
      signal: AbortSignal.timeout(8_000), redirect: "error",
    });
    if (linked.status !== 401 && !linked.ok) throw new Error("Account machine is unavailable.");
    if (linked.ok) {
      const identity = await linked.json() as { accountId?: string; machineId?: string };
      if (identity.accountId !== me.accountId || identity.machineId !== existing.machineId) {
        throw new Error("Account machine identity changed unexpectedly.");
      }
      const renamed = await request(`${origin}/api/account/machine/self`, {
        method: "PATCH", headers: { authorization: `Bearer ${existing.machineToken}`,
          "content-type": "application/json" },
        body: JSON.stringify({ name: computerName() }),
        signal: AbortSignal.timeout(8_000), redirect: "error",
      });
      if (!renamed.ok) throw new Error("Account computer name could not be updated.");
      return { accountId: existing.accountId, machineId: existing.machineId };
    }
  }
  const registration = await request(`${origin}/api/account/machines`, {
    method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ name: computerName() }),
    signal: AbortSignal.timeout(8_000), redirect: "error",
  });
  if (registration.status !== 201 && registration.status !== 200) {
    throw new Error(`Account machine registration failed (${registration.status}).`);
  }
  const row = await registration.json() as { id?: string; machineToken?: string };
  if (!row.id || !row.machineToken || !saveAccountLink({
    accountId: me.accountId, machineId: row.id, machineToken: row.machineToken,
  })) throw new Error("Account machine authorization could not be saved.");
  return { accountId: me.accountId, machineId: row.id };
}
