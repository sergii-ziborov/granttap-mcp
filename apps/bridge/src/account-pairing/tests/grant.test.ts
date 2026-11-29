import assert from "node:assert/strict";
import test from "node:test";
import { accountLinkStatus } from "../../account-link-state";
import { saveAccountLink } from "../../account-recovery/link";
import { mintPairingGrant } from "..";
import { ACCOUNT, GRANT, isolated, MACHINE, ORIGIN, service, TOKEN } from "./support";

test("a QR's grant is minted with the machine token and names this computer's machine", async t => {
  isolated(t);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN, automatic: true });
  const expiresAt = Date.now() + 15 * 60_000;
  const { request, calls } = service(() => Response.json({ grant: GRANT, expiresAt }, { status: 201 }));
  assert.deepEqual(await mintPairingGrant({ origin: ORIGIN, request }),
    { v: 1, origin: ORIGIN, grant: GRANT, expiresAt, machineId: MACHINE, automatic: true });
  assert.deepEqual(calls, [{ url: `${ORIGIN}/api/account/machine/pairing-grants`, method: "POST",
    authorization: `Bearer ${TOKEN}`, body: "{}" }]);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN });
  assert.equal((await mintPairingGrant({ origin: ORIGIN, request }))?.automatic, false);
});

test("no sign-in or no account service: no grant and no request", async t => {
  const { log } = isolated(t);
  const { request, calls } = service(() => Response.json({ grant: GRANT, expiresAt: Date.now() + 60_000 }, { status: 201 }));
  assert.equal(await mintPairingGrant({ origin: ORIGIN, request }), null);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN });
  assert.equal(await mintPairingGrant({ request }), null);
  assert.equal(calls.length, 0);
  assert.deepEqual(log, []);
});

test("a signed-out computer's grant request is kept as the revoked state", async t => {
  const { log } = isolated(t);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN });
  const { request } = service(() => Response.json({ error: "Machine access revoked." }, { status: 401 }));
  assert.equal(await mintPairingGrant({ origin: ORIGIN, request }), null);
  assert.equal(accountLinkStatus().state, "revoked");
  assert.equal(log.at(-1), "[account] this QR carries no account sign-in: GrantTap signed this computer out of its account\n");
});

test("an older, busy or unreachable service, or a bad grant, leaves the QR without one, one log line each", async t => {
  const { log } = isolated(t);
  saveAccountLink({ accountId: ACCOUNT, machineId: MACHINE, machineToken: TOKEN });
  const answers: Array<() => Response> = [
    () => new Response(null, { status: 404 }),
    () => Response.json({ code: "rate_limited" }, { status: 429 }),
    () => new Response("busy", { status: 503 }),
    () => Response.json({ grant: "short", expiresAt: Date.now() + 60_000 }, { status: 201 }),
    () => Response.json({ grant: GRANT, expiresAt: Date.now() - 1 }, { status: 201 }),
    () => { throw new TypeError("fetch failed"); },
  ];
  for (const answer of answers) assert.equal(await mintPairingGrant({ origin: ORIGIN, request: service(answer).request }), null);
  assert.equal(log.length, answers.length);
  assert.equal(log[0], "[account] this QR carries no account sign-in: GrantTap's account service does not issue pairing grants yet\n");
  assert.match(log[5]!, /could not be reached \(TypeError\)/);
  assert.equal(accountLinkStatus().state, "ok", "only a 401 says anything about the sign-in");
});
