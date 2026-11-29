import { readFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "../config/runtime/paths";
import { writePrivateFile } from "../config/access/write-private";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * This computer's machine credential in a GrantTap account. `automatic` is true while that account has no
 * passkey and no password (GrantTap created it for this computer); absent means the service never said so.
 */
export type AccountLink = { accountId: string; machineId: string; machineToken: string; automatic?: boolean };

function valid(value: unknown): value is AccountLink {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<AccountLink>;
  return typeof row.accountId === "string" && UUID.test(row.accountId)
    && typeof row.machineId === "string" && UUID.test(row.machineId)
    && typeof row.machineToken === "string" && TOKEN.test(row.machineToken)
    && (row.automatic === undefined || typeof row.automatic === "boolean");
}

/** The saved sign-in's file; its store lock serializes rewrites after a move (`account-link-state`). */
export function accountLinkPath(): string { return join(configDir(), "account-link.json"); }

export function loadAccountLink(): AccountLink | null {
  try {
    const row = JSON.parse(readFileSync(accountLinkPath(), "utf8")) as unknown;
    return valid(row) ? row : null;
  } catch { return null; }
}

export function saveAccountLink(value: AccountLink): boolean {
  if (!valid(value)) return false;
  const { accountId, machineId, machineToken, automatic } = value;
  const row = { accountId, machineId, machineToken, ...(automatic === undefined ? {} : { automatic }) };
  writePrivateFile(accountLinkPath(), `${JSON.stringify(row)}\n`);
  return true;
}
