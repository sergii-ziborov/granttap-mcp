import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { enrollMacAccount } from "../enroll";
import { loadAccountLink, saveAccountLink } from "../link";

test("Mac app passkey session links the local MCP as one revocable machine", async t => {
  const root = await mkdtemp(join(tmpdir(), "granttap-account-enroll-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(async () => { delete process.env.GRANTTAP_CONFIG_DIR;
    await rm(root, { recursive: true, force: true }); });
  const accountId = "11111111-1111-4111-8111-111111111111";
  const machineId = "22222222-2222-4222-8222-222222222222";
  const token = "A".repeat(43);
  const machineToken = "B".repeat(43);
  let registrations = 0;
  let renames = 0;
  const fakeFetch: typeof fetch = async (input, init) => {
    const path = String(input);
    const authorization = (init?.headers as Record<string, string>).authorization;
    assert.equal(authorization, `Bearer ${path.endsWith("machine/identity") || path.endsWith("machine/self")
      ? machineToken : token}`);
    if (String(input).endsWith("/api/account/me")) return Response.json({ accountId });
    if (path.endsWith("machine/identity")) return Response.json({ accountId, machineId });
    if (path.endsWith("machine/self")) {
      renames++;
      assert.equal(init?.method, "PATCH");
      assert.deepEqual(JSON.parse(String(init?.body)), { name: "Serhii’s MacBook Pro" });
      return Response.json({ renamed: true });
    }
    registrations++;
    assert.ok(String(input).endsWith("/api/account/machines"));
    assert.deepEqual(JSON.parse(String(init?.body)), { name: "Serhii’s MacBook Pro" });
    return Response.json({ id: machineId, machineToken, name: "Mac" });
  };
  const name = () => "Serhii’s MacBook Pro";
  assert.deepEqual(await enrollMacAccount(token, "https://granttap.com", fakeFetch, name),
    { accountId, machineId });
  assert.deepEqual(loadAccountLink(), { accountId, machineId, machineToken });
  assert.deepEqual(await enrollMacAccount(token, "https://granttap.com", fakeFetch, name),
    { accountId, machineId });
  assert.equal(registrations, 1);
  assert.equal(renames, 1);
});

/** A Mac signed in to account `from`, and the app's session for account `to`. */
async function signedInElsewhere(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "granttap-account-move-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(async () => { delete process.env.GRANTTAP_CONFIG_DIR;
    await rm(root, { recursive: true, force: true }); });
  const log: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: unknown) => { log.push(String(chunk)); return true; });
  const saved = { accountId: "44444444-4444-4444-8444-444444444444",
    machineId: "22222222-2222-4222-8222-222222222222", machineToken: "B".repeat(43), automatic: true };
  saveAccountLink(saved);
  return { saved, to: "11111111-1111-4111-8111-111111111111", session: "A".repeat(43), log };
}

test("the app's session for another account moves this Mac there with its own machine token", async t => {
  const { saved, to, session, log } = await signedInElsewhere(t);
  const asked: string[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    asked.push(`${init?.method ?? "GET"} ${path} ${(init?.headers as Record<string, string>).authorization}`);
    if (path === "/api/account/me") return Response.json({ accountId: to });
    assert.equal(path, "/api/account/machine/sign-in");
    assert.deepEqual(JSON.parse(String(init?.body)), { accountToken: session });
    return Response.json({ accountId: to, machineId: saved.machineId, outcome: "merged", automatic: false });
  };
  assert.deepEqual(await enrollMacAccount(session, "https://granttap.com", fakeFetch),
    { accountId: to, machineId: saved.machineId });
  assert.deepEqual(asked, [`GET /api/account/me Bearer ${session}`,
    `POST /api/account/machine/sign-in Bearer ${saved.machineToken}`]);
  assert.deepEqual(loadAccountLink(), { ...saved, accountId: to, automatic: false });
  assert.deepEqual(log, ["[account] this computer moved to GrantTap account 11111111… (signed in from the GrantTap app on this computer)\n"]);
});

test("an older account service keeps the refusal; a revoked machine registers anew; a delegated session is refused", async t => {
  const { saved, to, session } = await signedInElsewhere(t);
  const answering = (status: number): typeof fetch => async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/account/me") return Response.json({ accountId: to });
    if (path === "/api/account/machine/sign-in") return new Response(null, { status });
    return Response.json({ id: "33333333-3333-4333-8333-333333333333", machineToken: "C".repeat(43) }, { status: 201 });
  };
  await assert.rejects(enrollMacAccount(session, "https://granttap.com", answering(404)),
    /signed in to a different GrantTap account\. Remove it from that account first\./);
  await assert.rejects(enrollMacAccount(session, "https://granttap.com", answering(403)), /cannot sign this computer in/);
  assert.deepEqual(loadAccountLink(), saved);
  assert.deepEqual(await enrollMacAccount(session, "https://granttap.com", answering(401)),
    { accountId: to, machineId: "33333333-3333-4333-8333-333333333333" });
  assert.equal(loadAccountLink()?.machineToken, "C".repeat(43));
});

test("signing in again can relink a Mac whose account access was revoked", async t => {
  const root = await mkdtemp(join(tmpdir(), "granttap-account-relink-"));
  process.env.GRANTTAP_CONFIG_DIR = root;
  t.after(async () => { delete process.env.GRANTTAP_CONFIG_DIR;
    await rm(root, { recursive: true, force: true }); });
  const accountId = "11111111-1111-4111-8111-111111111111";
  const oldId = "22222222-2222-4222-8222-222222222222";
  const newId = "33333333-3333-4333-8333-333333333333";
  let registered = false;
  let revoked = false;
  const fakeFetch: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/api/account/me")) return Response.json({ accountId });
    if (String(input).endsWith("/api/account/machine/identity")) {
      return revoked ? new Response(null, { status: 401 }) : Response.json({ accountId, machineId: oldId });
    }
    if (!registered) { registered = true; return Response.json({ id: oldId, machineToken: "B".repeat(43) }); }
    return Response.json({ id: newId, machineToken: "C".repeat(43) });
  };
  await enrollMacAccount("A".repeat(43), "https://granttap.com", fakeFetch);
  revoked = true;
  assert.deepEqual(await enrollMacAccount("A".repeat(43), "https://granttap.com", fakeFetch),
    { accountId, machineId: newId });
  assert.equal(loadAccountLink()?.machineToken, "C".repeat(43));
});
