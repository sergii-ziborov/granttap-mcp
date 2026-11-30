import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import test from "node:test";
import { JSDOM } from "jsdom";
import { CARD_SCRIPTS } from "../../mcp-tools/connect/widget";

const asset = (name: string) => readFileSync(new URL(`../card/${name}`, import.meta.url), "utf8");
async function fixture(t: { after: (fn: () => void) => void }, silent = false) {
  const dom = new JSDOM(asset("widget.html"), { runScripts: "outside-only", url: "https://widget.example" });
  t.after(() => dom.window.close());
  const window = dom.window;
  const timers = new Map<number, () => void>();
  let timerId = 0;
  window.setTimeout = ((fn: () => void) => { timers.set(++timerId, fn); return timerId; }) as typeof window.setTimeout;
  window.clearTimeout = ((id: number) => { timers.delete(id); }) as typeof window.clearTimeout;
  const intervals: Array<() => void> = [];
  window.setInterval = ((fn: () => void) => { intervals.push(fn); return intervals.length; }) as typeof window.setInterval;
  let onResize = () => {};
  Object.defineProperty(window, "ResizeObserver", { value: class {
    constructor(fn: () => void) { onResize = fn; }
    observe() { onResize(); }
  } });
  const notifications: string[] = [];
  let failure = false;
  const calls: Array<{ name: string; arguments: unknown }> = [];
  let state: Record<string, unknown> = { status: "disconnected", providers: [] };
  let meta: Record<string, unknown> = {};
  window.postMessage = ((data: { id?: number; method: string; params: { name: string; arguments: unknown } }) => {
    if (data.id === undefined) { notifications.push(data.method); return; }
    if (silent) return;
    let result;
    if (data.method === "ui/initialize") result = { protocolVersion: "2026-01-26", hostCapabilities: { serverTools: {} } };
    else { calls.push(data.params); result = { structuredContent: state, _meta: { granttap: meta } }; }
    queueMicrotask(() => window.dispatchEvent(new window.MessageEvent("message", {
      source: window as unknown as Window, origin: "https://host.example", data: failure ? { jsonrpc: "2.0", id: data.id, error: { message: "failed" } } : { jsonrpc: "2.0", id: data.id, result },
    })));
  }) as typeof window.postMessage;
  for (const name of CARD_SCRIPTS) {
    new Script(asset(name), { filename: fileURLToPath(new URL(`../card/${name}`, import.meta.url)) })
      .runInContext(dom.getInternalVMContext());
  }
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  await settle();
  const button = (id: string) => window.document.getElementById(id) as unknown as { click(): void };
  const el = (id: string) => window.document.getElementById(id)!;
  return { window, calls, el, button, settle, notifications, resize: () => onResize(), poll: () => intervals.forEach(fn => fn()), fail: () => { failure = true; }, timeout: () => { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); }, set: (next: Record<string, unknown>, nextMeta = {}) => { state = next; meta = nextMeta; } };
}

test("widget initializes, checks status, and requires explicit reconnect confirmation", async (t) => {
  const ui = await fixture(t);
  assert.deepEqual(ui.calls.map(x => x.name), ["connection_status"]);
  assert.equal(ui.el("status").textContent, "Not paired");
  assert.equal(ui.el("connect").textContent, "Add a phone");
  ui.button("connect").click();
  await ui.settle();
  assert.equal(ui.calls.at(-1)?.name, "connect");
  ui.set({ status: "paired", phones: [{ name: "iPhone", status: "paired", lastSeenAt: null }], providers: [] });
  ui.button("refresh").click();
  await ui.settle();
  assert.match(ui.el("phones").textContent || "", /iPhone/);
  assert.equal(ui.el("connect").classList.contains("hidden"), true);
  assert.equal(ui.el("add-device").textContent, "Add another phone");
  assert.equal(ui.el("reconnect").classList.contains("hidden"), false);
  ui.button("add-device").click();
  assert.equal(ui.el("confirm").classList.contains("hidden"), false);
  ui.button("confirm-reconnect").click();
  await ui.settle();
  assert.equal(ui.calls.at(-1)?.name, "reconnect");
  assert.equal((ui.calls.at(-1)?.arguments as { confirmed: boolean }).confirmed, true);
  assert.equal((ui.calls.at(-1)?.arguments as { mode: string }).mode, "add_device");
  ui.button("add-device").click();
  ui.button("cancel").click();
  assert.equal(ui.el("confirm").classList.contains("hidden"), true);
  ui.button("reconnect").click();
  ui.button("cancel").click();
  assert.equal(ui.calls.length, 4);
  ui.button("reconnect").click();
  ui.button("confirm-reconnect").click();
  await ui.settle();
  assert.equal(ui.calls.at(-1)?.name, "reconnect");
  assert.equal((ui.calls.at(-1)?.arguments as { confirmed: boolean }).confirmed, true);
  assert.equal((ui.calls.at(-1)?.arguments as { mode: string }).mode, "reconnect");
});

const PASSKEY_URL = "https://granttap.com/connect#request=11111111-1111-4111-8111-111111111111";
const paired = { status: "paired", relay: "relay.granttap.com", phones: [], providers: [] };
const link = (state: string, extra: Record<string, unknown> = {}) =>
  ({ accountLink: { state, reason: "", checkedAt: 1_700_000_000_000, answeredBy: "monitor", ...extra } });

const hidden = (ui: { el: (id: string) => Element }, id: string) => ui.el(id).classList.contains("hidden");
const lastCall = (ui: { calls: Array<{ name: string; arguments: unknown }> }) => JSON.parse(JSON.stringify(ui.calls.at(-1)));

test("a signed-out computer gets one prominent Show a QR, which calls connect", async (t) => {
  const ui = await fixture(t);
  ui.set({ ...paired, ...link("revoked", { reason: "Machine access revoked." }) });
  ui.button("refresh").click();
  await ui.settle();
  assert.equal(ui.el("status").textContent, "Signed out of GrantTap · phones cannot reach this computer");
  assert.match(ui.el("card").className, /attention/);
  assert.equal(hidden(ui, "account-alert"), false);
  assert.equal(ui.el("account-alert-title").textContent, "Signed out of GrantTap");
  assert.match(ui.el("account-alert-detail").textContent || "", /no longer accepts this computer's sign-in \(Machine access revoked\)\. Phones cannot reach it through GrantTap's relay until it signs in again\. Show a QR and scan it with GrantTap on your phone: with a GrantTap app that has QR sign-in, the scan signs this computer in, with no passkey\. With an older app, sign in on granttap\.com \(granttap sign-in\)\./);
  assert.equal(ui.el("account-action").textContent, "Show a QR");
  const prominent = [...ui.window.document.querySelectorAll("#card button.primary")].filter(button => !button.closest(".hidden"));
  assert.deepEqual(prominent.map(button => button.id), ["account-action"], "one prominent action");
  assert.equal(ui.el("account-status").textContent, "Signed out by GrantTap.");
  assert.equal(hidden(ui, "add-passkey"), true, "a signed-out computer has no account to add a passkey to");
  ui.button("account-action").click();
  await ui.settle();
  assert.deepEqual(lastCall(ui), { name: "connect", arguments: {} });
});

test("an automatic account reads Signed in automatically; Add a passkey or login opens the optional page", async (t) => {
  const ui = await fixture(t);
  ui.set({ ...paired, ...link("ok", { automatic: true }) });
  ui.button("refresh").click();
  await ui.settle();
  assert.equal(hidden(ui, "account-alert"), true, "nothing needs doing");
  assert.equal(ui.el("account-status").textContent, "Signed in automatically · no passkey or login yet.");
  assert.equal(hidden(ui, "add-passkey"), false);
  assert.equal(ui.el("add-passkey").textContent, "Add a passkey or login");
  ui.set({ ...paired, ...link("ok", { automatic: true }) }, { passkeyUrl: PASSKEY_URL });
  ui.button("add-passkey").click();
  await ui.settle();
  assert.equal(ui.calls.at(-1)?.name, "sign_in");
  assert.equal(hidden(ui, "account-alert"), false);
  assert.equal(ui.el("account-alert-title").textContent, "Add a passkey or login");
  assert.match(ui.el("account-alert-detail").textContent || "", /give this computer's automatic GrantTap account its first passkey or login, or to sign it in to an account you already have \(its automatic account goes along when it holds nothing but this computer; otherwise this computer moves alone\)/);
  assert.match(ui.el("account-alert-detail").textContent || "", /valid for 15 minutes/);
  assert.equal(ui.el("passkey-link").getAttribute("href"), PASSKEY_URL);
  assert.equal(hidden(ui, "passkey-link"), false);
  assert.equal(hidden(ui, "add-passkey"), true, "the page link takes the button's place");
  assert.equal(hidden(ui, "account-action"), true);
  // A host that strips MCP metadata still hands the link over in structured output.
  ui.set({ ...paired, ...link("ok", { automatic: true }), passkeyUrl: PASSKEY_URL });
  ui.button("refresh").click();
  await ui.settle();
  assert.equal(ui.el("passkey-link").getAttribute("href"), PASSKEY_URL);
  ui.set({ ...paired, ...link("ok", { automatic: true }), passkeyUrl: "https://evil.example/connect#request=11111111-1111-4111-8111-111111111111" });
  ui.button("refresh").click();
  await ui.settle();
  assert.equal(hidden(ui, "passkey-link"), true, "only a granttap.com page is linked");
  ui.set({ ...paired, ...link("ok", { automatic: true, checkedAt: null }) });
  ui.button("refresh").click();
  await ui.settle();
  assert.equal(ui.el("account-status").textContent, "Signed in automatically; checking with GrantTap…");
});

test("each account state reads plainly; a subscription problem is text with Managed computers, not a sign-in", async (t) => {
  const ui = await fixture(t);
  const render = async (state: Record<string, unknown>) => { ui.set(state); ui.button("refresh").click(); await ui.settle(); };
  await render({ ...paired, ...link("none", { checkedAt: null }) });
  assert.equal(ui.el("status").textContent, "Not signed in to GrantTap · phones cannot reach this computer");
  assert.equal(ui.el("account-alert-title").textContent, "This computer is not signed in");
  assert.match(ui.el("account-alert-detail").textContent || "", /Show a QR and scan it with GrantTap on your phone: with a GrantTap app that has QR sign-in, the scan signs this computer in, with no passkey\./);
  assert.equal(ui.el("account-action").textContent, "Show a QR");
  assert.equal(ui.el("account-status").textContent, "Not signed in.");
  ui.button("account-action").click();
  await ui.settle();
  assert.deepEqual(lastCall(ui), { name: "connect", arguments: {} });
  // A QR the account service gave no sign-in (older service, rate limit, no answer): another QR would not help.
  const qrOnCard = (signsIn: boolean) => ({ ...paired, status: "pairing", expiresAt: Date.now() + 60_000, qrSignsIn: signsIn, ...link("none") });
  await render(qrOnCard(false));
  assert.match(ui.el("account-alert-detail").textContent || "", /The QR on this card only pairs: GrantTap's account service gave it no sign-in\. Sign in on granttap\.com with your GrantTap passkey or login instead\./);
  assert.match(ui.el("detail").textContent || "", /This QR only pairs: GrantTap's account service gave it no sign-in\./);
  ui.button("account-action").click();
  await ui.settle();
  assert.deepEqual([ui.el("account-action").textContent, lastCall(ui)], ["Sign in", { name: "sign_in", arguments: {} }]);
  await render({ ...qrOnCard(false), passkeyUrl: PASSKEY_URL });
  assert.equal(ui.el("account-alert-detail").textContent, "Open granttap.com to sign this computer in with your GrantTap "
    + "passkey or login. The page is valid for 15 minutes; the passkey or password is entered only there.");
  await render(qrOnCard(true));
  assert.equal(ui.el("account-action").textContent, "Show a QR", "a QR with a grant is the sign-in");
  assert.match(ui.el("detail").textContent || "", /With a GrantTap app that has QR sign-in, the scan also signs in, with no passkey\./);
  await render({ ...paired, ...link("seat_limit", { reason: "Every computer place is in use." }) });
  assert.equal(ui.el("status").textContent, "Not covered by your subscription · phones cannot reach this computer");
  assert.equal(ui.el("account-alert-title").textContent, "This computer is not covered by your subscription");
  assert.match(ui.el("account-alert-detail").textContent || "", /Turn another computer off under Managed computers/);
  assert.equal(hidden(ui, "account-action"), true);
  assert.equal(hidden(ui, "managed-computers"), false);
  assert.equal(ui.el("managed-computers").getAttribute("href"), "https://granttap.com/account#managed-computers");
  assert.match(ui.el("account-alert").className, /neutral/);
  await render({ ...paired, ...link("no_subscription") });
  assert.match(ui.el("account-alert-detail").textContent || "", /^Subscribe in GrantTap → Subscription/);
  await render({ ...paired, ...link("no_subscription", { automatic: true }) });
  assert.equal(ui.el("account-alert-title").textContent, "This computer's automatic account has no subscription");
  assert.match(ui.el("account-alert-detail").textContent || "", /^Show a QR and scan it with GrantTap on a phone signed in to your subscribed account: with a GrantTap app that has QR sign-in, the scan moves this computer there\. Or sign in to that account with Add a passkey or login/);
  assert.match(ui.el("account-alert").className, /neutral/);
  assert.equal(hidden(ui, "managed-computers"), true);
  assert.equal(ui.el("account-status").textContent, "Signed in automatically · not covered by a subscription.");
  assert.equal(hidden(ui, "add-passkey"), false);
  ui.button("account-action").click();
  await ui.settle();
  assert.deepEqual(lastCall(ui), { name: "reconnect", arguments: { confirmed: true, mode: "reconnect" } },
    "a paired computer's new QR is a reconnect; the button is the confirmation");
  await render({ ...paired, ...link("unreachable", { checkedAt: Date.now() - 5 * 60_000 }) });
  assert.equal(ui.el("account-alert-title").textContent, "GrantTap's account service is not answering");
  assert.match(ui.el("account-alert-detail").textContent || "", /Last tried 5 min ago\. If it lasts, sign in again\./);
  assert.equal(ui.el("account-action").textContent, "Sign in again");
  ui.button("account-action").click();
  await ui.settle();
  assert.equal(ui.calls.at(-1)?.name, "sign_in");
  assert.equal(ui.el("status").textContent, "Paired · no phone has connected yet", "the relay may still admit it");
  await render({ ...paired, ...link("ok") });
  assert.equal(hidden(ui, "account-alert"), true);
  assert.equal(hidden(ui, "add-passkey"), true, "an account with a passkey or login needs no prompt");
  assert.match(ui.el("account-status").textContent || "", /^Signed in\. Phones signed in to the same account link this computer/);
  await render({ ...paired, ...link("ok", { checkedAt: null }) });
  assert.equal(ui.el("account-status").textContent, "Signed in; checking with GrantTap…");
  await render({ ...paired, relay: "relay.example.net", ...link("none") });
  assert.equal(ui.el("status").textContent, "Paired · no phone has connected yet", "an own relay does not need the account");
  assert.equal(hidden(ui, "account-alert"), true);
  assert.equal(ui.el("account-status").textContent, "Not signed in · this computer's own relay needs no account.");
  // An older server sends only accountLinkSaved.
  await render({ ...paired, accountLinkSaved: true });
  assert.equal(hidden(ui, "account-alert"), true);
  await render({ ...paired, accountLinkSaved: false });
  assert.equal(ui.el("status").textContent, "Paired · no phone has connected yet");
});

test("an unpaired computer gets Add a phone, signed in or not: the QR's scan is its sign-in", async (t) => {
  const ui = await fixture(t);
  for (const state of ["ok", "none", "revoked"]) {
    ui.set({ status: "disconnected", relay: "", phones: [], providers: [], ...link(state) });
    ui.button("refresh").click();
    await ui.settle();
    assert.equal(ui.el("heading").textContent, "Connect a phone");
    assert.equal(ui.el("detail").textContent, "Tap Add a phone and scan the QR with GrantTap on your phone (Devices → Add a device (Scan QR)). With a GrantTap app that has QR sign-in, the scan also signs in, with no passkey.");
    assert.equal(ui.el("connect").textContent, "Add a phone");
    assert.equal(hidden(ui, "account-alert"), true, `${state}: the pairing panel is the one next step`);
    ui.button("connect").click();
    await ui.settle();
    assert.deepEqual(lastCall(ui), { name: "connect", arguments: {} });
  }
  assert.equal(ui.el("account-status").textContent, "Signed out by GrantTap.");
  ui.set({ status: "disconnected", relay: "", phones: [], providers: [], ...link("none") });
  ui.button("refresh").click();
  await ui.settle();
  assert.equal(ui.el("account-status").textContent, "Not signed in · scanning the pairing QR signs this computer in.");
});

test("widget clears secrets when paired or expired and ignores foreign messages", async (t) => {
  const ui = await fixture(t);
  const pairing = { status: "pairing", expiresAt: Date.now() + 60000, providers: [] };
  const secret = { pairingUri: "granttap://pair-v2?fixture", qrDataUrl: "data:image/png;base64,AA==" };
  ui.set(pairing, secret);
  ui.button("refresh").click();
  await ui.settle();
  assert.equal(ui.el("qr").getAttribute("src"), secret.qrDataUrl);
  assert.equal(ui.el("detail").textContent, "Open GrantTap on the phone and scan it. With a GrantTap app that has QR "
    + "sign-in, the scan also signs in, with no passkey. Keep this card open: the QR is only here, never in chat. Show it "
    + "only to the person at this computer.");
  ui.window.dispatchEvent(new ui.window.MessageEvent("message", {
    source: null, data: { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { status: "connected" } } },
  }));
  assert.equal(ui.el("status").textContent, "Waiting for a phone to scan the QR");
  ui.set({ status: "paired", providers: [{ id: "codex", detail: "<script>attack</script>" }] });
  ui.button("refresh").click();
  await ui.settle();
  assert.equal(ui.el("qr").hasAttribute("src"), false);
  assert.equal(ui.el("copy").classList.contains("hidden"), true);
  assert.equal(ui.el("providers").querySelector("script"), null);
  ui.set({ ...pairing, expiresAt: Date.now() - 1 }, secret);
  ui.button("refresh").click();
  await ui.settle();
  assert.equal(ui.el("status").textContent, "QR expired");
  assert.equal(ui.el("qr").hasAttribute("src"), false);
  const before = ui.calls.length;
  ui.poll();
  assert.equal(ui.calls.some((item) => item.name === "reconnect"), false);
  assert.equal(ui.calls.length, before);
  assert.equal(ui.el("new-qr").classList.contains("hidden"), false);
  ui.button("new-qr").click();
  assert.equal(ui.el("confirm").classList.contains("hidden"), false);
  assert.match(ui.el("confirm-copy").textContent || "", /saved pairing stays/);
  assert.equal(ui.calls.length, before);
  ui.button("cancel").click();
  assert.equal(ui.el("confirm").classList.contains("hidden"), true);
});


test("host errors restore controls and unavailable hosts provide a usable fallback", async (t) => {
  const ui = await fixture(t);
  ui.fail();
  ui.button("refresh").click();
  await ui.settle();
  assert.match(ui.el("message").textContent || "", /Refresh status before retrying/);
  assert.equal(ui.el("refresh").hasAttribute("disabled"), false);
  const missing = await fixture(t, true);
  missing.timeout();
  await missing.settle();
  assert.match(missing.el("message").textContent || "", /Interactive controls are unavailable/);
  assert.equal(missing.calls.length, 0);
});

test("legacy hosts can use the same controls; clipboard failures give QR fallback", async (t) => {
  const ui = await fixture(t, true);
  const legacyCalls: string[] = [];
  Object.defineProperty(ui.window, "openai", { value: { callTool: async (name: string) => {
    legacyCalls.push(name);
    return { structuredContent: { status: "pairing", expiresAt: Date.now() + 60000 },
      _meta: { granttap: { pairingUri: "granttap://pair-v2?fixture", qrDataUrl: "data:image/png;base64,AA==" } } };
  } } });
  ui.timeout();
  await ui.settle();
  assert.deepEqual(legacyCalls, ["connection_status"]);
  ui.button("copy").click();
  await ui.settle();
  assert.match(ui.el("message").textContent || "", /Clipboard is unavailable/);
  let copied = "";
  Object.defineProperty(ui.window.navigator, "clipboard", { value: { writeText: async (text: string) => { copied = text; } } });
  ui.button("copy").click();
  await ui.settle();
  assert.equal(copied, "granttap://pair-v2?fixture");
  assert.match(ui.el("message").textContent || "", /Pairing link copied/);
});

test("compatibility tool calls remain usable when the host also initializes MCP Apps", async (t) => {
  const dom = new JSDOM(asset("widget.html"), { runScripts: "outside-only", url: "https://widget.example" });
  t.after(() => dom.window.close());
  const called: string[] = [];
  Object.defineProperty(dom.window, "openai", { value: { callTool: async (name: string) => {
    called.push(name);
    return { structuredContent: { status: "paired", providers: [] } };
  } } });
  dom.window.postMessage = ((data: { id?: number; method: string }) => {
    if (data.method !== "ui/initialize") return;
    queueMicrotask(() => dom.window.dispatchEvent(new dom.window.MessageEvent("message", {
      source: dom.window as unknown as Window,
      origin: "https://host.example",
      data: { jsonrpc: "2.0", id: data.id, result: { protocolVersion: "2026-01-26", hostCapabilities: { serverTools: {} } } },
    })));
  }) as typeof dom.window.postMessage;
  for (const name of CARD_SCRIPTS) {
    new Script(asset(name), { filename: fileURLToPath(new URL(`../card/${name}`, import.meta.url)) })
      .runInContext(dom.getInternalVMContext());
  }
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(called, ["connection_status"]);
  (dom.window.document.getElementById("refresh") as HTMLElement).click();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(called, ["connection_status", "connection_status"]);
});


test("pending pairing refreshes while visible and host notifications update the card", async (t) => {
  const ui = await fixture(t);
  Object.defineProperty(ui.window.document, "hidden", { value: false });
  ui.set({ status: "pairing", expiresAt: Date.now() + 60000 });
  ui.button("refresh").click();
  await ui.settle();
  const count = ui.calls.length;
  ui.poll();
  await ui.settle();
  assert.equal(ui.calls.length, count + 1);
  ui.resize();
  assert.equal(ui.notifications.at(-1), "ui/notifications/size-changed");
  const notify = (method: string, params?: object, origin = "https://host.example") => ui.window.dispatchEvent(new ui.window.MessageEvent("message", {
    source: ui.window as unknown as Window, origin, data: { jsonrpc: "2.0", method, params },
  }));
  notify("ui/notifications/tool-result", { structuredContent: { status: "connected", phoneLastSeenAt: Date.now() } }, "https://foreign.example");
  assert.equal(ui.el("status").textContent, "Waiting for a phone to scan the QR");
  notify("ui/notifications/tool-result", { structuredContent: { status: "connected", phoneLastSeenAt: Date.now(), phones: [{ name: "iPhone", status: "seen", lastSeenAt: Date.now() }] } });
  assert.equal(ui.el("status").textContent, "Connected · iPhone is active now");
  assert.match(ui.el("phones").textContent || "", /iPhone/);
  assert.equal(ui.el("phones-empty").classList.contains("hidden"), true);
  const connectedCount = ui.calls.length;
  ui.poll();
  assert.equal(ui.calls.length, connectedCount);
  notify("ui/notifications/tool-cancelled");
  assert.match(ui.el("message").textContent || "", /Request cancelled/);
});

test("automatic updates switch sends an explicit preference and displays only confirmed state", async t => {
  const ui = await fixture(t);
  ui.set({ status: "paired", providers: [], runtimeUpdates: { enabled: true, lockedByEnvironment: false } });
  ui.button("refresh").click(); await ui.settle();
  assert.equal(ui.el("automatic-updates").getAttribute("aria-checked"), "true");
  ui.set({ status: "paired", providers: [], runtimeUpdates: { enabled: false, lockedByEnvironment: false } });
  ui.button("automatic-updates").click(); await ui.settle();
  assert.equal(ui.calls.at(-1)?.name, "set_runtime_auto_update");
  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls.at(-1)?.arguments)), { enabled: false });
  assert.equal(ui.el("automatic-updates").getAttribute("aria-checked"), "false");
  ui.fail(); ui.button("automatic-updates").click(); await ui.settle();
  assert.equal(ui.el("automatic-updates").getAttribute("aria-checked"), "false");
});

test("service-disabled updates remain disabled after refresh restores the other controls", async t => {
  const ui = await fixture(t);
  ui.set({ status: "paired", providers: [], runtimeUpdates: { enabled: false, lockedByEnvironment: true } });
  ui.button("refresh").click(); await ui.settle();
  assert.equal(ui.el("automatic-updates").hasAttribute("disabled"), true);
  assert.match(ui.el("updates-detail").textContent || "", /Turned off by this computer.s service settings/);
  const before = ui.calls.length; ui.button("automatic-updates").click(); await ui.settle();
  assert.equal(ui.calls.length, before);
  assert.equal(ui.el("refresh").hasAttribute("disabled"), false);
});
