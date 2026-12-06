import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isPrimaryRuntimeMonitor, LEADERSHIP_TTL_MS, monitorLeadership } from "../../../apps/bridge/src/monitor/support/leadership";
import { providerProcessEnvironment } from "../../../apps/bridge/src/reply/process";

async function configured(t: { after: (fn: () => void) => void }): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "granttap-leadership-"));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  const previousPrimary = process.env.GRANTTAP_MONITOR_PRIMARY;
  process.env.GRANTTAP_CONFIG_DIR = root;
  delete process.env.GRANTTAP_MONITOR_PRIMARY;
  t.after(() => {
    if (previous == null) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = previous;
    if (previousPrimary == null) delete process.env.GRANTTAP_MONITOR_PRIMARY;
    else process.env.GRANTTAP_MONITOR_PRIMARY = previousPrimary;
  });
  return root;
}

test("a lease held by a recycled process id is reclaimed once it goes unrenewed", async (t) => {
  const root = await configured(t);
  const lock = join(root, "monitor.lock");
  // This computer's real failure: the id belonged to the monitor when it was
  // written, and later to a long-lived HTTP service that never renews the lease.
  await writeFile(lock, `${process.pid}:someone-elses-token`, { mode: 0o600 });
  const stale = new Date(Date.now() - LEADERSHIP_TTL_MS - 60_000);
  await utimes(lock, stale, stale);

  const messages: string[] = [];
  const leadership = monitorLeadership(Date.now, (message) => messages.push(message));
  assert.equal(leadership.acquire(), true, "an unrenewed lease never blocks publishing");
  assert.match(await readFile(lock, "utf8"), new RegExp(`^${process.pid}:`));
  assert.deepEqual(messages, [], "reclaiming is normal, not something to report");
  leadership.release();
});

test("a renewed lease keeps one publisher and says why the other is silent", async (t) => {
  const root = await configured(t);
  const lock = join(root, "monitor.lock");
  const messages: string[] = [];
  let clock = Date.now();
  const leader = monitorLeadership(() => clock, (message) => messages.push(message));
  assert.equal(leader.acquire(), true);

  const follower = monitorLeadership(() => clock, (message) => messages.push(message));
  assert.equal(follower.acquire(), false, "a live, renewed lease holds");
  assert.equal(messages.length, 1);
  assert.match(messages[0]!, /publishes nothing/);
  assert.match(messages[0]!, new RegExp(`held by pid ${process.pid}`));

  // The refusal is reported, then rate limited rather than repeated every tick.
  assert.equal(follower.acquire(), false);
  assert.equal(messages.length, 1);

  // Renewing keeps the lease fresh, so the follower still cannot take it.
  const before = (await stat(lock)).mtimeMs;
  clock += 1_000;
  assert.equal(leader.acquire(), true);
  assert.ok((await stat(lock)).mtimeMs >= before);

  leader.release();
  assert.equal(follower.acquire(), true, "a released lease is free immediately");
  follower.release();
});

test("the persistent primary replaces a per-chat publisher without killing it", async (t) => {
  const root = await configured(t);
  const lock = join(root, "monitor.lock");
  const peer = monitorLeadership();
  assert.equal(peer.acquire(), true);
  assert.match(await readFile(lock, "utf8"), /:peer$/);

  const primary = monitorLeadership(undefined, undefined, undefined, true);
  assert.equal(primary.acquire(), true);
  assert.match(await readFile(lock, "utf8"), /:primary$/);

  assert.equal(peer.acquire(), false, "the previous owner becomes a follower on its next tick");
  assert.equal(primary.acquire(), true);
  primary.release();
});

test("the scheduled Windows monitor takes over after a per-chat publisher started first", async (t) => {
  const root = await configured(t);
  const perChat = monitorLeadership();
  assert.equal(perChat.acquire(), true);
  const windowsMonitor = monitorLeadership(Date.now, () => {}, () => true, isPrimaryRuntimeMonitor("win32"));
  t.after(() => { windowsMonitor.release(); perChat.release(); });

  assert.equal(windowsMonitor.acquire(), true);
  assert.match(await readFile(join(root, "monitor.lock"), "utf8"), /:installed-.*:primary$/);
  assert.equal(perChat.acquire(), false);
});

test("a departed primary does not silence the next one for a whole lease", async (t) => {
  const root = await configured(t);
  const lock = join(root, "monitor.lock");
  // launchd runs one persistent monitor, so this lease belongs to a primary that
  // is gone. Its recorded id is alive -- it now belongs to an unrelated process --
  // which is exactly why liveness must not gate the takeover.
  await writeFile(lock, `${process.pid}:a-departed-primary:primary`, { mode: 0o600 });
  const unrenewed = new Date(Date.now() - LEADERSHIP_TTL_MS - 1_000);
  await utimes(lock, unrenewed, unrenewed);

  const messages: string[] = [];
  const primary = monitorLeadership(Date.now, (message) => messages.push(message), undefined, true);
  assert.equal(primary.acquire(), true, "an unrenewed lease never silences the publisher");
  assert.match(await readFile(lock, "utf8"), /:primary$/);
  assert.deepEqual(messages, [], "taking over from a departed primary is normal");
  primary.release();
});

test("a chat that inherited the monitor's environment cannot take the primary's lease", async (t) => {
  const root = await configured(t);
  const lock = join(root, "monitor.lock");
  const monitor = monitorLeadership(undefined, undefined, undefined, true);
  assert.equal(monitor.acquire(), true);
  // Chats started from the phone inherit the monitor's environment.
  process.env.GRANTTAP_MONITOR_PRIMARY = "1";
  const chatServer = monitorLeadership();
  assert.equal(chatServer.acquire(), false, "the MCP server in a chat stays a follower");
  assert.match(await readFile(lock, "utf8"), /:primary$/);
  assert.equal(providerProcessEnvironment().GRANTTAP_MONITOR_PRIMARY, undefined,
    "agents started from the phone do not receive the monitor-only flag");
  assert.equal(monitor.acquire(), true);
  monitor.release();
});

test("the installed monitor takes the lease from a chat that claimed primary on an older release", async (t) => {
  const root = await configured(t);
  const lock = join(root, "monitor.lock");
  // An older release's MCP server, inherited the flag, alive and renewing.
  await writeFile(lock, `${process.pid}:legacy-chat:primary`, { mode: 0o600 });
  const monitor = monitorLeadership(undefined, undefined, undefined, true);
  assert.equal(monitor.acquire(), true);
  const owner = await readFile(lock, "utf8");
  assert.match(owner, /:installed-.*:primary$/);
  // That older release reads only the suffix, so it stays a follower.
  assert.equal(owner.trim().endsWith(":primary"), true);
  const second = monitorLeadership(undefined, undefined, undefined, true);
  assert.equal(second.acquire(), false, "a second installed monitor waits for the first");
  monitor.release();
});

test("the lease expires within a few publish ticks, not minutes", () => {
  // The phone waits out this window with no sessions and no load.
  assert.ok(LEADERSHIP_TTL_MS <= 120_000, `lease TTL is ${LEADERSHIP_TTL_MS}ms`);
});

test("an offline primary cannot evict the connected handler", async t => {
  const root = await configured(t);
  const lock = join(root, "monitor.lock");
  const connectedPeer = monitorLeadership();
  const owner = await readFile(lock, "utf8");
  const offlinePrimary = monitorLeadership(Date.now, () => {}, () => false, true);
  t.after(() => { offlinePrimary.release(); connectedPeer.release(); });

  assert.equal(offlinePrimary.acquire(), false);
  assert.equal(await readFile(lock, "utf8"), owner,
    "periodic transfer polling must not renew an offline receiver's claim");
  assert.equal(connectedPeer.acquire(), true);
});

test("disconnect releases routing immediately and reconnect restores primary ownership", async t => {
  const root = await configured(t);
  const lock = join(root, "monitor.lock");
  let online = true;
  const primary = monitorLeadership(Date.now, () => {}, () => online, true);
  const peer = monitorLeadership(Date.now, () => {});
  t.after(() => { primary.release(); peer.release(); });
  assert.equal(peer.acquire(), false);

  online = false;
  assert.equal(primary.acquire(), false);
  assert.equal(peer.acquire(), true, "the phone must not wait for a ninety-second lease");
  assert.match(await readFile(lock, "utf8"), /:peer$/);
  assert.equal(primary.acquire(), false, "offline polling cannot reclaim the lease");

  online = true;
  assert.equal(primary.acquire(), true);
  assert.equal(peer.acquire(), false);
  assert.match(await readFile(lock, "utf8"), /:primary$/);
});

test("a leader whose lease renewal the disk refuses keeps publishing instead of crashing", async t => {
  const root = await configured(t);
  const lock = join(root, "monitor.lock");
  const leadership = monitorLeadership(Date.now, () => {});
  t.after(async () => { await chmod(lock, 0o600).catch(() => {}); leadership.release(); });
  assert.equal(leadership.acquire(), true);
  // A full disk refused exactly this rewrite and the throw ended the MCP server.
  await chmod(lock, 0o400);
  assert.doesNotThrow(() => leadership.acquire());
  assert.equal(leadership.acquire(), true, "the lease still names this process");
});
