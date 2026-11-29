import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { resetAccountCheckFailures, resetIdentityReports } from "../../account-link-state";

export const ORIGIN = "https://granttap.test";
export const MANAGED_RELAY = "wss://relay.granttap.com";
export const ACCOUNT = "11111111-1111-4111-8111-111111111111";
export const PHONE_ACCOUNT = "33333333-3333-4333-8333-333333333333";
export const MACHINE = "22222222-2222-4222-8222-222222222222";
export const TOKEN = "A".repeat(43);
export const GRANT = "G".repeat(43);

export type Call = { url: string; method: string; authorization?: string; body: string };

/** A private config directory for one test, and the `[account] …` lines written to the helper log. */
export function isolated(t: TestContext): { root: string; log: string[] } {
  const root = mkdtempSync(join(tmpdir(), "granttap-account-pairing-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  resetAccountCheckFailures();
  resetIdentityReports();
  const log: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: unknown) => { log.push(String(chunk)); return true; });
  t.after(() => { delete process.env.GRANTTAP_CONFIG_DIR; rmSync(root, { recursive: true, force: true }); });
  return { root, log };
}

/** A fake account service: every call is recorded, and `answer` decides the response. */
export function service(answer: (call: Call) => Response | Promise<Response>): { request: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const request: typeof fetch = async (input, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call = { url: String(input), method: init?.method ?? "GET", authorization: headers.authorization,
      body: typeof init?.body === "string" ? init.body : "" };
    calls.push(call);
    return answer(call);
  };
  return { request, calls };
}
