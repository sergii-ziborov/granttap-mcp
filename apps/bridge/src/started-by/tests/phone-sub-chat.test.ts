import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { UserMessage } from "../../../../../packages/protocol/schema";
import { linkStartedFromPhone } from "../../monitor/handlers/user-message";
import { countedRuns, countStartedRuns, forgetCountedRuns, recordStartedChildren, startedChildIds }
  from "../../session-catalog/started-children";
import { attachStartedBy, startedByParents } from "../attach";
import { rememberStartedLinks, startedByKey, startedByLink, startedChildLinks } from "../links";

test("a chat the phone starts for another one is linked beneath it, and drawn there", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "granttap-sub-chat-"));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = folder;
  t.after(() => {
    if (previous === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = previous;
    rmSync(folder, { recursive: true, force: true });
  });
  const parent = { agent: "claude" as const, sessionId: "parent-chat-0001" };
  const message = UserMessage.parse({ type: "user.message", text: "Draw the hero image", agent: "codex",
    cwd: "/repo", startedBy: parent, createdAt: 1 });
  assert.deepEqual(message.startedBy, parent);
  assert.throws(() => UserMessage.parse({ type: "user.message", text: "x", createdAt: 1,
    startedBy: { agent: "someone", sessionId: "x" } }), "a parent of an unknown agent is refused");

  linkStartedFromPhone("codex", "child-chat-0001", message.startedBy);
  assert.deepEqual(startedByLink({ agent: "codex", sessionId: "child-chat-0001" })?.parent, parent);
  linkStartedFromPhone("claude", "parent-chat-0001", parent);
  assert.equal(startedByLink(parent), undefined, "a chat is never its own parent");
  linkStartedFromPhone("codex", "plain-chat-0001", undefined);
  assert.equal(startedByLink({ agent: "codex", sessionId: "plain-chat-0001" }), undefined);

  const [row] = attachStartedBy([{ sessionId: "child-chat-0001", agent: "codex", state: "working", startedAt: 1,
    lastActivityAt: 2, tokensSession: 0, tokensLastTurn: 0 }], []);
  assert.deepEqual(row!.startedBy, parent, "the catalog names the chat it was started for");
});

test("a chat the phone started, once guessed beneath another, is let go in the file and in the runs counted there", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "granttap-released-"));
  const previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = folder;
  t.after(() => {
    if (previous === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = previous;
    rmSync(folder, { recursive: true, force: true });
  });
  // 2 December 2026: a runtime before 0.8.226 guessed the Pythilo chat beneath the chat that cleaned ~/dev, and
  // wrote it down; 0.8.226 stopped naming that parent on the row but kept sending the run under it to the phone.
  const now = Date.now();
  const parent = { agent: "claude" as const, sessionId: "f15f2ebf-c840-46a0-89cb-dc5c647ab569" };
  const pythilo = { agent: "claude" as const, sessionId: "a1f63988-647e-4d72-9027-5166ee35695d" };
  const review = { agent: "claude" as const, sessionId: "b234182b-0000-4000-8000-000000000001" };
  const named = { agent: "codex" as const, sessionId: "019a8c01-0000-7000-8000-0000000named" };
  rememberStartedLinks([{ ...pythilo, parent, source: "transcript", at: now - 60_000 },
    { ...review, parent, source: "process", at: now - 60_000 },
    { ...named, parent, source: "process", at: now - 60_000 }], [], now);
  countStartedRuns([pythilo, review, named].map((child) => ({ parent,
    run: { sessionId: child.sessionId, end: "answered" as const, picture: false, at: now - 30_000 } })), now);
  const phoneStarted = new Set([pythilo.sessionId, named.sessionId]);

  const links = startedByParents([], now, phoneStarted);
  assert.equal(links.has(startedByKey(pythilo)), false);
  assert.equal(startedByLink(pythilo), undefined, "the guessed link is gone from the file too");
  assert.deepEqual(startedChildLinks(parent).map((link) => link.sessionId).sort(), [named.sessionId, review.sessionId].sort(),
    "a run its own process named stays, phone-started or not");

  assert.equal(recordStartedChildren([], now, phoneStarted), 0);
  assert.deepEqual([...countedRuns().of(parent).keys()].sort(), [named.sessionId, review.sessionId].sort());
  assert.deepEqual(startedChildIds(parent).ids.sort(), [named.sessionId, review.sessionId].sort(),
    "the phone is no longer told the parent started it");
  assert.equal(forgetCountedRuns(() => false, now), 0, "nothing to let go of writes nothing");
  assert.equal(startedByParents([], now, phoneStarted).size, 2, "a second catalog finds nothing more to let go of");
});
