import assert from "node:assert/strict";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { WebSocketServer } from "ws";
import { generateKeyPair, open } from "../../../../../packages/core/crypto";
import { RelayClient } from "../../../../../packages/core/relay-client";
import { directLane } from "../../../../../packages/core/outbound-scheduler";
import { MAX_CHECKED_CHATS } from "../../../../../packages/protocol/schema";
import type { ChatsReadResult, ComputerCheckResult, Payload } from "../../../../../packages/protocol/schema";
import { saveRuntimeConfig } from "../../config";
import { handleMonitorMessage } from "../../monitor/handlers/inbound";
import { publishedCatalog, rememberPublishedCatalog } from "../../session-catalog";
import { scanSessions } from "../../sessions";
import { checkResult, openChats } from "..";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function computer(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "granttap-computer-check-"));
  const logs = join(root, "claude", "project");
  mkdirSync(logs, { recursive: true });
  const names = ["GRANTTAP_CONFIG_DIR", "GRANTTAP_CLAUDE_PROJECTS_DIR", "GRANTTAP_CODEX_DIR",
    "GRANTTAP_CODEX_SESSIONS_DIR", "GRANTTAP_GROK_SESSIONS_DIR", "GRANTTAP_CURSOR_DIR"];
  const before = Object.fromEntries(names.map(name => [name, process.env[name]]));
  for (const name of names) process.env[name] = join(root, "empty");
  process.env.GRANTTAP_CONFIG_DIR = join(root, "config");
  process.env.GRANTTAP_CLAUDE_PROJECTS_DIR = join(root, "claude");
  const say = (chat: string, role: "user" | "assistant", text: string) => appendFileSync(join(logs, `${chat}.jsonl`),
    JSON.stringify({ type: role, uuid: `${chat}-${text}`, sessionId: chat, cwd: root, timestamp: new Date().toISOString(),
      message: { role, content: [{ type: "text", text }], ...(role === "assistant" ? { stop_reason: "end_turn" } : {}) } }) + "\n");
  say("first-chat", "user", "Start the first task");
  say("second-chat", "user", "Start the second task");
  saveRuntimeConfig({ meshEnabled: false, providerSettings: { claude: true, codex: false, cursor: false, grok: false } });
  const server = new WebSocketServer({ port: 0 });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const machine = generateKeyPair(), asking = generateKeyPair(), waiting = generateKeyPair();
  const frames: { nonce: string; box: string }[] = [];
  server.on("connection", socket => socket.on("message", raw => frames.push(JSON.parse(raw.toString()))));
  const client = new RelayClient({ relayUrl: `ws://127.0.0.1:${address.port}`, room: "check", role: "machine",
    deviceName: "Fixture", senderId: "machine", myPublicKey: machine.publicKey, mySecretKey: machine.secretKey,
    peerPublicKey: asking.publicKey, extraPeerPublicKeys: [waiting.publicKey] }, { autoReconnect: false });
  t.after(async () => {
    client.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const name of names) { if (before[name] == null) delete process.env[name]; else process.env[name] = before[name]; }
    rmSync(root, { recursive: true, force: true });
  });
  rememberPublishedCatalog(client, { ...scanSessions(), type: "sessions.status", machine: "Fixture", generatedAt: Date.now(),
    agents: [{ agent: "claude", installed: true, hookConfigured: true, version: "2.1.0" },
      { agent: "codex", installed: false, hookConfigured: false }] });
  await client.connect();
  const settled = async (count: number) => { while (frames.length < count) await new Promise(r => setTimeout(r, 2)); };
  await settled(2); // hello, once for each phone
  const reads = (secret: string) => frames.flatMap(frame => {
    const text = open(frame.nonce, frame.box, machine.publicKey, secret) as Payload | null;
    return text ? [text] : [];
  });
  let published = 0;
  const ask = async <T extends object>(payload: Payload): Promise<T> => {
    frames.length = 0;
    assert.equal(await handleMonitorMessage(client, payload, { leadership: { acquire: () => true },
      subscriptions: new Set(), publish: async () => { published += 1; }, peerPublicKey: asking.publicKey }), true);
    await settled(1);
    assert.deepEqual(reads(waiting.secretKey), [], "the answer is for the phone that asked");
    return reads(asking.secretKey)[0] as unknown as T;
  };
  return { client, ask, say, frames, reads, settled, asking, waiting, published: () => published };
}

test("one check lists the live chats, and one read returns only those that changed", { timeout: 20_000 }, async t => {
  const mac = await computer(t);
  const check = await mac.ask<ComputerCheckResult>({ type: "computer.check", requestId: id(1), createdAt: 0 });
  assert.equal(check.type, "computer.check.result", "a phone whose clock is years off is answered too");
  assert.equal(check.requestId, id(1));
  assert.deepEqual(check.agents, [{ agent: "claude", version: "2.1.0" }], "only agents installed here");
  assert.deepEqual(check.chats!.map(chat => chat.sessionId).sort(), ["first-chat", "second-chat"]);
  assert.ok(check.chats!.every(chat => chat.revision));
  assert.doesNotMatch(JSON.stringify(check), /Start the first task/, "a check carries no messages");

  const first = await mac.ask<ChatsReadResult>({ type: "chats.read", requestId: id(2), createdAt: 1,
    chats: [{ sessionId: "first-chat" }, { sessionId: "second-chat" }, { sessionId: "elsewhere" }] });
  assert.deepEqual(first.missing, ["elsewhere"]);
  assert.deepEqual(first.chats.map(chat => chat.activity.sessionId), ["first-chat", "second-chat"]);
  assert.match(JSON.stringify(first.chats[0]!.activity.entries), /Start the first task/);
  const held = first.chats.map(chat => ({ sessionId: chat.activity.sessionId, revision: chat.revision }));
  assert.deepEqual(held.map(chat => chat.revision), held.map(chat =>
    check.chats!.find(row => row.sessionId === chat.sessionId)!.revision), "the check names the same revision");

  mac.say("second-chat", "assistant", "The second task is done");
  const next = await mac.ask<ChatsReadResult>({ type: "chats.read", requestId: id(3), createdAt: 2, chats: held });
  assert.deepEqual(next.unchanged, ["first-chat"]);
  assert.deepEqual(next.chats.map(chat => chat.activity.sessionId), ["second-chat"]);
  assert.match(JSON.stringify(next.chats[0]!.activity.entries), /The second task is done/);
  const again = await mac.ask<ComputerCheckResult>({ type: "computer.check", requestId: id(4), createdAt: 3 });
  assert.equal(again.chats!.find(chat => chat.sessionId === "second-chat")!.state, "idle", "a finished turn is seen at once");
});

test("a busy computer checks the working chat first and answers from the catalog when time runs out",
  { timeout: 20_000 }, async t => {
    const mac = await computer(t);
    const catalog = publishedCatalog(mac.client)!;
    const first = catalog.sessions.find(chat => chat.sessionId === "first-chat")!;
    const second = catalog.sessions.find(chat => chat.sessionId === "second-chat")!;
    const idle = { ...first, state: "idle" as const, tokensSession: 42, contextTokensUsed: 21 };
    const working = { ...second, state: "working" as const };
    const status = { ...catalog, sessions: [idle, working] };
    mac.say("second-chat", "assistant", "Done");

    let elapsed = 0;
    const pending = checkResult(id(5), status, () => elapsed);
    // The first chat finishes. Other work holds the event loop before the next chat can be read.
    setImmediate(() => { elapsed = 2_000; });
    const result = await pending;
    const checked = result.chats!.find(chat => chat.sessionId === second.sessionId)!;
    assert.equal(checked.state, "idle");
    assert.ok(checked.revision);
    const fallback = result.chats!.find(chat => chat.sessionId === first.sessionId);
    assert.deepEqual(fallback, { sessionId: first.sessionId, agent: first.agent, state: "idle",
      tokensSession: 42, contextTokensUsed: 21, lastActivityAt: first.lastActivityAt });
    assert.deepEqual(status.sessions.map(row => row.sessionId), ["first-chat", "second-chat"]);
    const next = await checkResult(id(6), status, () => elapsed);
    assert.ok(next.chats!.every(row => row.revision), "a later check observes every chat when time permits");
  });

test("a check delayed before the first read keeps the most recent active chats within the wire limit",
  { timeout: 20_000 }, async t => {
    const mac = await computer(t);
    assert.equal((await checkResult(id(7), undefined)).chats, undefined, "no catalog is different from an empty list");
    const catalog = publishedCatalog(mac.client)!;
    const [first, second] = catalog.sessions;
    const idle = Array.from({ length: MAX_CHECKED_CHATS }, (_, n) => ({
      ...first!, state: "idle" as const, sessionId: `idle-${n}`, lastActivityAt: n,
    }));
    const working = { ...second!, state: "working" as const, lastActivityAt: 1 };
    let elapsed = 0;
    setImmediate(() => { elapsed = 2_000; });
    const result = await checkResult(id(8), { ...catalog, sessions: [...idle, working] }, () => elapsed);
    assert.equal(result.chats!.length, MAX_CHECKED_CHATS);
    assert.equal(result.chats![0]!.sessionId, working.sessionId);
    assert.equal(result.chats![0]!.revision, undefined);
    assert.equal(result.chats![1]!.sessionId, `idle-${MAX_CHECKED_CHATS - 1}`);
    assert.equal(result.chats!.at(-1)!.sessionId, "idle-1");
  });

test("a chat on the screen is pinned while it is asked for, and only its opening asks for a new list",
  { timeout: 20_000 }, async t => {
    const mac = await computer(t);
    const read = (n: number) => mac.ask<ChatsReadResult>({ type: "chats.read", requestId: id(n), createdAt: n, open: true,
      chats: [{ sessionId: "first-chat" }] });
    await read(1);
    await read(2);
    assert.equal(mac.published(), 1);
    assert.deepEqual(openChats(mac.client), ["first-chat"]);
    assert.deepEqual(openChats(mac.client, Date.now() + 61_000), [], "a closed chat is let go");
  });

test("a phone that asks is sent load and transcripts no more, until an earlier app subscribes from it",
  { timeout: 20_000 }, async t => {
    const mac = await computer(t);
    const load = () => mac.client.send({ type: "machine.load", machine: "Fixture", monitorCpuPercent: 1,
      monitorMemoryBytes: 1, agents: [], generatedAt: Date.now() }, "phone", { reliable: false });
    await mac.ask({ type: "computer.check", requestId: id(1), createdAt: 1 });
    mac.frames.length = 0;
    await load();
    await mac.settled(1);
    assert.equal(mac.reads(mac.waiting.secretKey).length, 1, "the other phone still waits for it");
    assert.equal(mac.reads(mac.asking.secretKey).length, 0);
    mac.client.audience.asksItself(mac.waiting.publicKey, true);
    assert.equal(mac.client.audience.hasFollowers, false);
    mac.frames.length = 0;
    await load();
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(mac.frames.length, 0, "nobody waits: nothing is sealed, and nothing fails");
    await mac.ask({ type: "session.subscribe", sessionId: "first-chat", active: true, createdAt: 2 });
    assert.equal(mac.client.audience.hasFollowers, true);
  });

test("both answers go ahead of every broadcast", () => {
  const at = { requestId: id(1), generatedAt: 1 };
  assert.equal(directLane({ type: "computer.check.result", endpointId: "mac", machine: "Mac", agents: [], usage: [], ...at }, {}), "answer");
  assert.equal(directLane({ type: "chats.read.result", chats: [], unchanged: [], remaining: [], missing: [], ...at }, {}), "answer");
});
