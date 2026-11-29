import { pollAnswer, recordAccountCheck } from "../account-link-state";
import { loadAccountLink } from "../account-recovery/link";
import { jsonObject, requestSignal, say, secure, serviceOrigin, unanswered, type AccountServiceOptions } from "./service";

const GRANT = /^[A-Za-z0-9_-]{43}$/;

/**
 * The `account` field of the sealed pair-v2 mailbox payload. Whoever opens the mailbox first (the scanning
 * phone) redeems `grant` at `origin` and so ends up in one account with this computer. It never goes in
 * the visible QR URI or in `phone.pairing.json`.
 */
export type PairingAccountGrant = {
  v: 1;
  origin: string;
  grant: string;
  expiresAt: number;
  machineId: string;
  automatic: boolean;
};

function none(reason: string): null {
  say(`this QR carries no account sign-in: ${reason}`);
  return null;
}

async function mint(options: AccountServiceOptions): Promise<PairingAccountGrant | null> {
  const origin = serviceOrigin(options);
  const link = loadAccountLink();
  if (!origin || !link) return null;
  if (!secure(origin)) return none("GrantTap's account service must be reached over https");
  let response: Response;
  try {
    response = await (options.request ?? fetch)(`${origin}/api/account/machine/pairing-grants`, {
      method: "POST", headers: { authorization: `Bearer ${link.machineToken}`,
        "content-type": "application/json", accept: "application/json" },
      body: "{}", signal: requestSignal(options.signal), redirect: "error",
    });
  } catch (error) { return none(unanswered(error)); }
  if (response.status === 401) {
    // The machine token no longer works: that is this computer's account-link state, for every process.
    recordAccountCheck("sign-in", await pollAnswer(response), Date.now(), link);
    return none("GrantTap signed this computer out of its account");
  }
  if (response.status === 404) return none("GrantTap's account service does not issue pairing grants yet");
  if (response.status === 429) return none("this computer already has five open QR codes that sign in a phone");
  if (response.status !== 201 && response.status !== 200) return none(`GrantTap's account service answered ${response.status}`);
  const body = await jsonObject(response);
  if (typeof body.grant !== "string" || !GRANT.test(body.grant) || typeof body.expiresAt !== "number"
    || !Number.isSafeInteger(body.expiresAt) || body.expiresAt <= Date.now()) {
    return none("GrantTap's account service sent a grant this computer cannot use");
  }
  return { v: 1, origin, grant: body.grant, expiresAt: body.expiresAt, machineId: link.machineId,
    automatic: link.automatic === true };
}

/**
 * Mint the one-time account grant a QR carries (15 minutes, single use, minted with this computer's machine
 * token). Null when there is no sign-in or service, the service predates grants (404), cannot be reached, or
 * signed this computer out (401, kept as the revoked state). Never throws; each failure is one log line.
 */
export async function mintPairingGrant(options: AccountServiceOptions = {}): Promise<PairingAccountGrant | null> {
  try {
    return await mint(options);
  } catch (error) {
    return none(error instanceof Error ? error.message : String(error));
  }
}
