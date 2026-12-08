import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  accountFolder, accountSlug, AgentAccountRefused, addAgentAccount, listAgentAccounts, registryPath, removeAgentAccount,
} from "../registry";
import { accountSandbox } from "./support";

test("an account's id is its name as a lowercase ASCII slug, unique on the computer", () => {
  const none = new Set<string>();
  assert.equal(accountSlug("Work", none), "work");
  assert.equal(accountSlug("  Client X / 2026 ", none), "client-x-2026");
  assert.equal(accountSlug("Café Crème", none), "cafe-creme");
  assert.equal(accountSlug("Работа", none), "account", "a name without Latin letters or digits");
  assert.equal(accountSlug("Работа", new Set(["account"])), "account-2");
  assert.equal(accountSlug("Дом", new Set(["account", "account-2"])), "account-3");
  assert.equal(accountSlug("Work", new Set(["work"])), "work-2");
  assert.equal(accountSlug("Work 2", new Set(["work-2"])), "work-2-2");
  const long = accountSlug("A very long account name for one client", new Set());
  assert.match(long, /^[a-z0-9][a-z0-9-]{0,31}$/);
  assert.match(accountSlug("A very long account name for one client", new Set([long])), /^[a-z0-9][a-z0-9-]{0,31}$/);
});

test("adding writes a private registry and makes the account's folder in the home folder", (t) => {
  const { home } = accountSandbox(t);
  assert.deepEqual(listAgentAccounts(), [], "no registry, no accounts");
  const { account, folderExisted } = addAgentAccount(" Work ", 1_000);
  assert.deepEqual(account, { id: "work", agent: "claude", label: "Work", createdAt: 1_000 });
  assert.equal(folderExisted, false);
  assert.equal(accountFolder("work"), join(home, ".claude-work"));
  assert.equal(statSync(join(home, ".claude-work")).isDirectory(), true);
  if (process.platform !== "win32") {
    assert.equal(statSync(registryPath()).mode & 0o777, 0o600);
    assert.equal(statSync(join(home, ".claude-work")).mode & 0o777, 0o700);
  }
  assert.deepEqual(JSON.parse(readFileSync(registryPath(), "utf8")), { version: 1, accounts: [account] });
  assert.equal(addAgentAccount("Work").account.id, "work-2", "a second account of the same name");
  assert.equal(addAgentAccount("Работа").account.id, "account");
  assert.deepEqual(listAgentAccounts().map((item) => item.id), ["work", "work-2", "account"]);
});

test("a computer has at most eight accounts", (t) => {
  accountSandbox(t);
  for (let index = 1; index <= 8; index += 1) addAgentAccount(`Client ${index}`);
  assert.throws(() => addAgentAccount("Ninth"), (error: unknown) => error instanceof AgentAccountRefused
    && /already has 8 Claude Code accounts/.test(error.message));
  assert.equal(listAgentAccounts().length, 8);
  assert.throws(() => addAgentAccount("   "), AgentAccountRefused);
});

test("removing drops the entry but never the folder, which a new account of that name uses again", (t) => {
  const { home } = accountSandbox(t);
  addAgentAccount("Work");
  addAgentAccount("Home");
  writeFileSync(join(home, ".claude-work", "kept.txt"), "transcripts and sign-in stay");
  assert.equal(removeAgentAccount("work")?.label, "Work");
  assert.equal(removeAgentAccount("work"), undefined, "an account already removed");
  assert.deepEqual(listAgentAccounts().map((item) => item.id), ["home"]);
  assert.equal(existsSync(join(home, ".claude-work", "kept.txt")), true);
  const again = addAgentAccount("Work");
  assert.equal(again.account.id, "work");
  assert.equal(again.folderExisted, true);
});

test("an unreadable registry, or rows that are not accounts, are ignored", (t) => {
  accountSandbox(t);
  writeFileSync(registryPath(), "{ not json");
  assert.deepEqual(listAgentAccounts(), []);
  writeFileSync(registryPath(), JSON.stringify({ version: 1, accounts: [
    { id: "work", agent: "claude", label: "Work", createdAt: 1 },
    { id: "work", agent: "claude", label: "Duplicate", createdAt: 2 },
    { id: "../escape", agent: "claude", label: "Bad", createdAt: 3 },
    { id: "codex", agent: "codex", label: "Other agent", createdAt: 4 },
    { id: "nolabel", agent: "claude", label: "", createdAt: 5 },
  ] }));
  assert.deepEqual(listAgentAccounts(), [{ id: "work", agent: "claude", label: "Work", createdAt: 1 }]);
  writeFileSync(registryPath(), JSON.stringify({ version: 2, accounts: [] }));
  assert.deepEqual(listAgentAccounts(), [], "a newer registry shape is not guessed at");
});
