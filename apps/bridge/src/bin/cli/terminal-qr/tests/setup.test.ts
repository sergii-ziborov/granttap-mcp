import assert from "node:assert/strict";
import test from "node:test";
import {
  helperNote, pairThenInstallHelper, setupNextStep, setupPairing, type SetupPairingDeps, type SetupState,
} from "../setup";

/** Setup's pairing step with fakes, and what it did: QRs shown and accounts ensured. */
function step(overrides: Partial<SetupPairingDeps>) {
  const done = { qrs: 0, ensured: 0 };
  const deps: SetupPairingDeps = {
    paired: false, needsSignIn: true, interactive: true,
    ensure: async () => { done.ensured++; return { state: "created" }; },
    showQr: async () => { done.qrs++; },
    ...overrides,
  };
  return { run: () => setupPairing(deps), done };
}

test("an unpaired computer gets the QR in a terminal whether it is signed in or not", async () => {
  for (const needsSignIn of [true, false]) {
    const { run, done } = step({ needsSignIn });
    assert.equal(await run(), "paired");
    assert.deepEqual(done, { qrs: 1, ensured: 0 }, "the QR's own account step makes an account when needed");
  }
  const quiet = step({ interactive: false });
  assert.equal(await quiet.run(), null, "no terminal, no QR");
  assert.deepEqual(quiet.done, { qrs: 0, ensured: 0 });
  const broken = step({ showQr: async () => { throw new Error("relay down"); } });
  assert.equal(await broken.run(), "failed");
});

test("a paired computer without a working sign-in gets an account and is told to scan a reconnect QR", async () => {
  const signedOut = step({ paired: true });
  assert.equal(await signedOut.run(), "needs-scan");
  assert.deepEqual(signedOut.done, { qrs: 0, ensured: 1 }, "setup shows no QR for a paired computer; phone reconnect does");
  const unavailable = step({ paired: true, ensure: async () => ({ state: "unavailable" }) });
  assert.equal(await unavailable.run(), "needs-scan", "the reconnect QR tries the account again");
  const ownRelay = step({ paired: true, ensure: async () => ({ state: "skipped" }) });
  assert.equal(await ownRelay.run(), null, "an own relay needs no account");
  const signedIn = step({ paired: true, needsSignIn: false });
  assert.equal(await signedIn.run(), null);
  assert.deepEqual(signedIn.done, { qrs: 0, ensured: 0 });
});

test("setup ends with the one next action: the scan first, then hooks, then ready", () => {
  const state = (overrides: Partial<SetupState>): SetupState =>
    ({ paired: true, pairing: null, codex: false, cursor: false, codexReady: false, ...overrides });
  assert.equal(setupNextStep(state({ pairing: "needs-scan", codex: true })),
    "Next: run granttap phone reconnect and scan the QR with GrantTap on your iPhone; the scan signs this computer in. "
      + "With a GrantTap app that has no QR sign-in yet, run granttap sign-in instead.");
  assert.equal(setupNextStep(state({ paired: false, pairing: "failed" })), "Next: run granttap phone add in a terminal, "
    + "or use Add a phone on the GrantTap connection card in your coding app, and scan the QR with GrantTap; the scan "
    + "pairs the phone and signs in.");
  assert.equal(setupNextStep(state({ codex: true, codexReady: true })), "Codex confirmed both GrantTap hooks are trusted and enabled.");
  assert.match(setupNextStep(state({ codex: true })), /^Next: review GrantTap hooks/);
  assert.match(setupNextStep(state({ cursor: true })), /^Next: keep the GrantTap plugin\./);
  assert.equal(setupNextStep(state({ pairing: "paired" })), "Ready. Continue from GrantTap on your controller device.");
  for (const pairing of ["paired", "failed", "needs-scan", null] as const) {
    const step = setupNextStep(state({ pairing, paired: pairing !== "failed" }));
    // The QR comes first; granttap sign-in is named only for a GrantTap app that cannot sign in by QR yet.
    assert.doesNotMatch(step.replace("With a GrantTap app that has no QR sign-in yet, run granttap sign-in instead.", ""),
      /granttap sign-in|passkey/, "the passkey is optional and never the first step");
  }
});

test("the background helper is installed after the QR wrote the pairing, and also when pairing throws", async () => {
  const order: string[] = [];
  const done = await pairThenInstallHelper(async () => { order.push("pairing written"); return "paired"; },
    () => { order.push("helper installed"); return { status: "installed" as const, detail: "unit" }; });
  assert.deepEqual(order, ["pairing written", "helper installed"]);
  assert.deepEqual(done, { pairing: "paired", helper: { status: "installed", detail: "unit" } });
  let installed = 0;
  await assert.rejects(pairThenInstallHelper(async () => { throw new Error("relay"); }, () => { installed++; }), /relay/);
  assert.equal(installed, 1);
});

test("setup says why the helper is missing, and nothing when it is installed", () => {
  assert.deepEqual(helperNote({ status: "installed", detail: "x" }), []);
  assert.deepEqual(helperNote({ status: "already", detail: "x" }), []);
  assert.deepEqual(helperNote({ status: "manual", detail: "GrantTap runs from npm's temporary npx cache." }),
    ["Background helper not installed, so GrantTap will not start by itself when you sign in to this computer: "
      + "GrantTap runs from npm's temporary npx cache."]);
});
