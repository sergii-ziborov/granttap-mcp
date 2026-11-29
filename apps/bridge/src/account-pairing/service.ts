import { accountServiceOrigin } from "../account-link-state/origin";

/**
 * Where GrantTap's account service is and how to reach it. Every function in this module takes these, so
 * tests inject both and never reach granttap.com; `signal` bounds a whole QR's account step.
 */
export type AccountServiceOptions = { origin?: string; request?: typeof fetch; signal?: AbortSignal };

/** Each request's own limit; a caller's `signal` can end it sooner. */
const REQUEST_TIMEOUT_MS = 8_000;

/** The account service to use: the caller's, else the one every process uses (none in tests). */
export function serviceOrigin(options: AccountServiceOptions): string | undefined {
  return options.origin ?? accountServiceOrigin();
}

/** A machine token or a new account's token never goes over plain http. */
export function secure(origin: string): boolean {
  try { return new URL(origin).protocol === "https:"; } catch { return false; }
}

export function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

/** One `[account] …` line in the helper log. */
export function say(line: string): void {
  process.stderr.write(`[account] ${line}\n`);
}

/** Why a request got no answer, in a few words: offline, DNS, TLS or a timeout. */
export function unanswered(error: unknown): string {
  const code = (error as { cause?: { code?: unknown } })?.cause?.code;
  const name = typeof code === "string" ? code : error instanceof Error ? error.name : "error";
  return `GrantTap's account service could not be reached (${name})`;
}

/** The JSON body as an object, or `{}` when it is not one. */
export async function jsonObject(response: Response): Promise<Record<string, unknown>> {
  try {
    const body = await response.json() as unknown;
    return body && typeof body === "object" ? body as Record<string, unknown> : {};
  } catch { return {}; }
}
