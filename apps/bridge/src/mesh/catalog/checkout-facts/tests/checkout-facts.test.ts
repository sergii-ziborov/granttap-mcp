import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createCheckoutFacts } from "..";
import { checkoutFingerprint } from "../fingerprint";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=Test",
  "-c", "user.email=test@example.test", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

function repository(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "granttap-checkout-facts-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "repo");
  mkdirSync(join(root, "inside"), { recursive: true });
  git(root, "init", "-q", "-b", "main");
  git(root, "commit", "-q", "--allow-empty", "-m", "first");
  return { base, root };
}

test("a commit, a branch, a remote and packed branches each change the fingerprint; work in progress does not", t => {
  const { root } = repository(t), folder = join(root, "inside");
  let last = checkoutFingerprint(folder);
  assert.ok(last);
  writeFileSync(join(folder, "draft.txt"), "work");
  assert.equal(checkoutFingerprint(folder), last);
  for (const change of [
    () => git(root, "commit", "-q", "--allow-empty", "-m", "second"),
    () => git(root, "switch", "-q", "-c", "other"),
    () => git(root, "remote", "add", "origin", "https://github.com/example/repository.git"),
    () => git(root, "pack-refs", "--all"),
    () => git(root, "switch", "-q", "--detach"),
  ]) {
    change();
    const next = checkoutFingerprint(folder);
    assert.ok(next);
    assert.notEqual(next, last);
    last = next;
  }
});

test("a linked worktree follows its own checkout and the repository's shared branches", t => {
  const { base, root } = repository(t), linked = join(base, "linked");
  git(root, "worktree", "add", "-q", "-b", "task", linked);
  const main = checkoutFingerprint(root), before = checkoutFingerprint(linked);
  assert.ok(before);
  git(linked, "commit", "-q", "--allow-empty", "-m", "task work");
  assert.notEqual(checkoutFingerprint(linked), before);
  assert.equal(checkoutFingerprint(root), main);
});

test("a folder without a repository is remembered until one appears, and a bare one is never guessed at", t => {
  const { base } = repository(t), plain = join(base, "plain"), bare = join(base, "bare.git");
  const missing = checkoutFingerprint(plain);
  mkdirSync(plain);
  const empty = checkoutFingerprint(plain);
  assert.notEqual(empty, missing);
  git(plain, "init", "-q");
  assert.notEqual(checkoutFingerprint(plain), empty);
  execFileSync("git", ["init", "-q", "--bare", bare]);
  assert.equal(checkoutFingerprint(bare), undefined);
  assert.equal(checkoutFingerprint("relative"), undefined);
});

test("facts are read again after a change, after ten minutes, and when Git had not answered", async () => {
  let reads = 0, now = 1_000, mark: string | undefined = "one", unanswered = false;
  const facts = createCheckoutFacts(async root => {
    reads++;
    return { root, canonicalRepositoryId: "repo", revision: `r${reads}`, ...(unanswered ? { unanswered } : {}) } as never;
  }, () => mark, () => now);
  assert.equal((await facts("/a")).revision, "r1");
  (await facts("/a")).revision = "spoiled";
  assert.equal((await facts("/a")).revision, "r1");
  mark = "two";
  assert.equal((await facts("/a")).revision, "r2");
  now += 11 * 60_000;
  assert.equal((await facts("/a")).revision, "r3");
  mark = undefined;
  await facts("/a"); await facts("/a");
  assert.equal(reads, 5);
  mark = "three"; unanswered = true;
  await facts("/a"); await facts("/a");
  assert.equal(reads, 7);
});
