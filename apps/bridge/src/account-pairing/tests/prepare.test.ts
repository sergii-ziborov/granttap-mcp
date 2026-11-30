import assert from "node:assert/strict";
import test from "node:test";
import { loadAccountLink, saveAccountLink } from "../../account-recovery/link";
import { prepareQrAccount } from "..";
import { ACCOUNT, GRANT, isolated, MACHINE, MANAGED_RELAY, ORIGIN, service, TOKEN } from "./support";

test("an unsigned computer's QR gets an automatic account and a grant for the mailbox", async t => {
  isolated(t);
  const expiresAt = Date.now() + 15 * 60_000;
  const { request, calls } = service(call => call.url.endsWith("/machines/automatic")
    ? Response.json({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN, automatic: true }, { status: 201 })
    : Response.json({ grant: GRANT, expiresAt }, { status: 201 }));
  const prepared = await prepareQrAccount(MANAGED_RELAY, { origin: ORIGIN, request });
  assert.equal(prepared.account.state, "created");
  assert.deepEqual(prepared.grant, { v: 1, origin: ORIGIN, grant: GRANT, expiresAt, machineId: MACHINE, automatic: true });
  assert.deepEqual(calls.map(call => call.url), [`${ORIGIN}/api/account/machines/automatic`,
    `${ORIGIN}/api/account/machine/pairing-grants`]);
  assert.equal(calls[1]?.authorization, `Bearer ${TOKEN}`);
});

test("an own relay, or a computer without a working account, gets no grant", async t => {
  isolated(t);
  const { request, calls } = service(() => new Response(null, { status: 503 }));
  assert.deepEqual(await prepareQrAccount("wss://own.example", { origin: ORIGIN, request }),
    { account: { state: "skipped", link: null, reason: "This computer's relay is not GrantTap's, so it needs no GrantTap account." },
      grant: null });
  const unavailable = await prepareQrAccount(MANAGED_RELAY, { origin: ORIGIN, request });
  assert.equal(unavailable.account.state, "unavailable");
  assert.equal(unavailable.grant, null);
  assert.equal(calls.length, 1, "no grant is asked for without an account");
});

test("a sign-in GrantTap revoked before any check noticed gets a fresh automatic account and a grant in the same QR", async t => {
  isolated(t);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: "B".repeat(43) });
  const fresh = { accountId: "44444444-4444-4444-8444-444444444444", machineId: "55555555-5555-4555-8555-555555555555",
    machineToken: TOKEN, automatic: true };
  const expiresAt = Date.now() + 15 * 60_000;
  const { request, calls } = service(call => {
    if (call.url.endsWith("/machines/automatic")) return Response.json(fresh, { status: 201 });
    return call.authorization === `Bearer ${TOKEN}` ? Response.json({ grant: GRANT, expiresAt }, { status: 201 })
      : Response.json({ error: "Machine access revoked." }, { status: 401 });
  });
  const prepared = await prepareQrAccount(MANAGED_RELAY, { origin: ORIGIN, request });
  assert.equal(prepared.account.state, "created");
  assert.deepEqual(prepared.grant, { v: 1, origin: ORIGIN, grant: GRANT, expiresAt, machineId: fresh.machineId, automatic: true });
  assert.deepEqual(calls.map(call => call.url.slice(ORIGIN.length)), ["/api/account/machine/pairing-grants",
    "/api/account/machines/automatic", "/api/account/machine/pairing-grants"]);
  assert.deepEqual(loadAccountLink(), fresh);
});

test("a hung account service never holds the QR past the step's time limit", async t => {
  isolated(t);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN });
  const hung: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
  });
  // A real hung request holds its socket open; this one holds nothing, and AbortSignal.timeout does not keep
  // the event loop alive, so the test keeps it alive until the step's limit fires.
  const keepAlive = setInterval(() => {}, 1_000);
  const started = Date.now();
  const prepared = await prepareQrAccount(MANAGED_RELAY, { origin: ORIGIN, request: hung, timeoutMs: 50 })
    .finally(() => clearInterval(keepAlive));
  assert.ok(Date.now() - started < 2_000);
  assert.deepEqual(prepared, { account: { state: "existing", link: loadAccountLink() }, grant: null });
});
