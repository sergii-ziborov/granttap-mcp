import assert from "node:assert/strict";
import test from "node:test";
import { broadcastAudience, broadcastReach, LISTENING_WINDOW_MS, PeerAudience, phoneWakeOptions, type PeerPresence }
  from "../../audience";
import { DAY, HOUR } from "./support";

const now = 1_800_000_000_000;
const presence = (seen: Record<string, number | null>): PeerPresence => ({
  primary: "primary", lastSeenAt: (key) => seen[key] ?? null });
const none = () => undefined;

test("a broadcast reaches the first pairing and phones heard within a day; an approval every phone the pairing accepts", () => {
  const peers = ["primary", "now", "hour", "day-ago", "week", "forty-days", "never"];
  const seen = presence({ primary: now - 3 * DAY, now: now - 1_000, hour: now - HOUR, "day-ago": now - LISTENING_WINDOW_MS,
    week: now - 7 * DAY, "forty-days": now - 40 * DAY });
  assert.deepEqual(broadcastAudience(peers, "listening", seen, none, now), ["primary", "now", "hour"],
    "the first pairing always; a phone silent a full day or never heard does not listen");
  assert.deepEqual(broadcastAudience(peers, "reachable", seen, none, now), peers,
    "an approval reaches a phone silent forty days that is in someone's hand now, as before");
  assert.deepEqual(broadcastAudience(peers, "listening", undefined, none, now), peers, "without presence, every peer as before");
  assert.deepEqual(broadcastAudience(peers, "listening", seen, (key) => key === "week" ? now - 5 : undefined, now),
    ["primary", "now", "hour", "week"], "a phone heard on this connection listens before any file says so");
});

test("approvals and anything that wakes a phone reach every phone the pairing accepts; the rest only phones that listen", () => {
  const at = { createdAt: now };
  assert.equal(broadcastReach({ type: "sessions.status", machine: "Mac", sessions: [], generatedAt: now }, {}), "listening");
  assert.equal(broadcastReach({ type: "machine.heartbeat", machine: "Mac", ...at }, { reliable: false }), "listening");
  assert.equal(broadcastReach({ type: "approval.request", requestId: "r", agent: "claude", kind: "permission", tool: "Bash",
    title: "Run tests", risk: "low", ...at }, {}), "reachable");
  assert.equal(broadcastReach({ type: "approval.resolved", requestId: "r", status: "applied", resolvedAt: now }, {}),
    "reachable", "a resolution follows its request, so no phone keeps a card that was answered elsewhere");
  assert.equal(broadcastReach({ type: "agent.event", kind: "question", text: "Which branch?", ...at }, { wake: true }), "reachable");
  assert.equal(broadcastReach({ type: "session.sealed", sessionId: "s", nonce: "n", box: "b", ...at }, { reach: "reachable" }),
    "reachable", "a sealed chat payload carries its inner payload's reach, and so does its key grant");
});

// 2026-12-07: the lock screen kept showing "An agent is waiting for an authenticated decision" for status lines,
// 30-minute delay notices and Task results; tapping one opened nothing, because none of them was a decision.
test("only an approval, a question or a sign-in asks the relay to wake the phone; the rest keeps its reach", () => {
  const at = { createdAt: now };
  const woken = (payload: Parameters<typeof phoneWakeOptions>[0]) => phoneWakeOptions(payload, { ttlMs: 60_000, wake: true });
  assert.equal(woken({ type: "approval.request", requestId: "r", agent: "claude", kind: "permission", tool: "Bash",
    title: "Run tests", risk: "low", ...at }).wake, true);
  assert.equal(woken({ type: "agent.event", kind: "question", text: "Which branch?", ...at }).wake, true);
  assert.equal(woken({ type: "signin.request", id: "s", url: "https://example.com", service: "Example",
    expiresAt: now + 60_000, ...at }).wake, true);
  const status = woken({ type: "agent.event", kind: "status", text: "No answer for 30 minutes.", ...at });
  assert.equal(status.wake, undefined);
  assert.equal(status.reach, "reachable", "a sleeping phone still finds it first when GrantTap opens");
  assert.equal(status.urgent, true);
  assert.equal(status.ttlMs, 60_000);
  const sealed = { type: "session.sealed" as const, sessionId: "s", nonce: "n", box: "b", ...at };
  assert.equal(phoneWakeOptions(sealed, { wake: true }).wake, true, "a chat payload was judged before it was sealed");
  assert.deepEqual(phoneWakeOptions({ type: "agent.event", kind: "status", text: "Done", ...at }, { ttlMs: 5 }), { ttlMs: 5 });
});

test("a phone that comes back joins the audience once and the connection hands its read state over again", () => {
  let clock = now, joined = 0;
  const seen: Record<string, number> = { primary: now - HOUR, stale: now - 3 * DAY };
  const audience = new PeerAudience({ peers: () => ["primary", "stale", "removed"], allowed: (key) => key !== "removed",
    presence: () => presence(seen), joined: () => { joined += 1; }, now: () => clock });
  assert.deepEqual(audience.peers("listening"), ["primary"]);
  assert.equal(joined, 1, "a new connection starts with nothing handed over");
  audience.peers("listening");
  assert.equal(joined, 1, "the same audience hands nothing over again");
  clock += 1_000;
  audience.heardFrom("stale");
  assert.deepEqual(audience.peers("listening"), ["primary", "stale"]);
  assert.equal(joined, 2, "the returning phone gets catalogs, chat heads and Mesh again");
  audience.peers("reachable");
  audience.peers("listening");
  assert.equal(joined, 2);
  assert.deepEqual(new PeerAudience({ peers: () => ["old-first", "other"], allowed: (key) => key === "other",
    presence: () => presence({}), joined: () => {} }).peers("listening"), ["other"],
  "a pairing whose first phone is gone and no other has been heard keeps every authorized phone");
  assert.deepEqual(new PeerAudience({ peers: () => ["primary", "stale"], allowed: () => true,
    presence: () => { throw new Error("unreadable presence"); }, joined: () => {} }).peers("listening"), ["primary", "stale"],
  "presence that cannot be read keeps every authorized phone rather than silencing one");
});
