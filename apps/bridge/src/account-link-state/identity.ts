import { withStoreLock } from "../../../../packages/core/store-file-lock";
import { accountLinkPath, loadAccountLink, saveAccountLink, type AccountLink } from "../account-recovery/link";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** What the account service says this computer's machine belongs to, from an identity or requests body. */
export type ServerIdentity = { accountId?: string; machineId?: string; automatic?: boolean };
/** The saved sign-in after a comparison, and whether its account is not the one it was before. */
export type IdentityFollow = { link: AccountLink; moved: boolean };

/** Machine ids already reported as another computer's, so a server bug is one log line, not one per poll. */
const strangers = new Set<string>();

/** The fields a body carries, each only when it has the right shape; anything else is left out. */
export function identityFrom(body: unknown): ServerIdentity {
  if (!body || typeof body !== "object") return {};
  const row = body as Record<string, unknown>;
  return {
    ...(typeof row.accountId === "string" && UUID.test(row.accountId) ? { accountId: row.accountId } : {}),
    ...(typeof row.machineId === "string" && UUID.test(row.machineId) ? { machineId: row.machineId } : {}),
    ...(typeof row.automatic === "boolean" ? { automatic: row.automatic } : {}),
  };
}

/** The response's JSON body, or `{}` when it has none: reading it never consumes the response. */
export async function bodyOf(response: Response): Promise<unknown> {
  try { return await response.clone().json(); } catch { return {}; }
}

/**
 * Follow the account service when it says this computer's machine now belongs to another account (a phone
 * scan or a merge moved it): `account-link.json` keeps its machine id and token and takes the new account
 * id and `automatic` flag. The rewrite runs under the file's lock and only while the saved sign-in is still
 * the one that was checked, so a sign-in saved meanwhile is never overwritten and the move is logged once.
 * Another machine id in the answer is a server bug: it is logged once and the saved sign-in is kept.
 */
export function followServerIdentity(identity: ServerIdentity, checked: AccountLink): IdentityFollow {
  const unchanged = { link: checked, moved: false };
  if (identity.machineId && identity.machineId !== checked.machineId) {
    if (!strangers.has(identity.machineId)) {
      strangers.add(identity.machineId);
      process.stderr.write(`[account] GrantTap's account service named another computer (${identity.machineId.slice(0, 8)}…) `
        + "for this computer's sign-in; keeping the saved sign-in\n");
    }
    return unchanged;
  }
  const accountChanged = identity.accountId !== undefined && identity.accountId !== checked.accountId;
  const automaticChanged = identity.automatic !== undefined && identity.automatic !== (checked.automatic === true);
  if (!accountChanged && !automaticChanged) return unchanged;
  try {
    return withStoreLock(accountLinkPath(), () => {
      const current = loadAccountLink();
      if (!current || current.machineId !== checked.machineId || current.machineToken !== checked.machineToken) {
        return { link: current ?? checked, moved: false };
      }
      const next: AccountLink = { ...current, accountId: identity.accountId ?? current.accountId,
        automatic: identity.automatic ?? current.automatic };
      const moved = next.accountId !== checked.accountId;
      if (next.accountId === current.accountId && next.automatic === current.automatic) return { link: current, moved };
      if (!saveAccountLink(next)) return unchanged;
      if (next.accountId !== current.accountId) {
        process.stderr.write(`[account] this computer moved to GrantTap account ${next.accountId.slice(0, 8)}… `
          + "(joined by a phone scan or a merge)\n");
      }
      return { link: next, moved };
    }, { waitMs: 500 });
  } catch {
    // A busy lock or a full disk keeps the saved sign-in; the next check follows the move.
    return unchanged;
  }
}

/** For tests: forget which other machine ids were reported. */
export function resetIdentityReports(): void { strangers.clear(); }
