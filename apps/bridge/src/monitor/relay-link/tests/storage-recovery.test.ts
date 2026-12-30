import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { watchStorage } from "..";
import { droppedRequestLog } from "../../dropped-requests";

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 500_000 });
  const root = mkdtempSync(join(tmpdir(), "granttap-recovery-"));
  const directory = join(root, "unavailable");
  let count = 0;
  const recovery = watchStorage({ refreshConnection: () => { count++; } }, directory);
  t.after(() => { recovery.close(); rmSync(root, { recursive: true, force: true }); });
  const elapsed = (ms: number) => t.mock.timers.tick(ms);
  return { directory, recovery, elapsed, refreshes: () => count };
}

const full = Object.assign(new Error("write refused at a private path"), { code: "ENOSPC" });

test("disk errors wait for a successful write and trigger one fresh subscription", t => {
  const { directory, recovery, elapsed, refreshes } = fixture(t);
  recovery.failed(new Error("ENOSPC in text is not a system error"));
  elapsed(30_000);
  recovery.failed(full);
  elapsed(20_000);
  recovery.failed(full);
  elapsed(10_000);
  assert.equal(refreshes(), 0);
  mkdirSync(directory);
  elapsed(30_000);
  assert.equal(refreshes(), 1);
  assert.deepEqual(readdirSync(directory), []);
  elapsed(300_000);
  assert.equal(refreshes(), 1);
});

test("a new connection or shutdown cancels recovery and a late failure cannot revive it", t => {
  const { directory, recovery, elapsed, refreshes } = fixture(t);
  mkdirSync(directory);
  recovery.failed(full);
  recovery.connected();
  elapsed(40_000);
  assert.equal(refreshes(), 0);
  recovery.failed(new Error("other failure"));
  elapsed(40_000);
  assert.equal(refreshes(), 0);
  recovery.failed(full);
  recovery.close();
  recovery.failed(full);
  elapsed(40_000);
  assert.equal(refreshes(), 0);
});

test("a new quota failure cannot start a reconnect loop on a nearly full disk", t => {
  const { directory, recovery, elapsed, refreshes } = fixture(t);
  mkdirSync(directory);
  const quota = Object.assign(new Error(), { code: "EDQUOT" });
  recovery.failed(quota);
  elapsed(30_000);
  assert.equal(refreshes(), 1);
  recovery.failed(quota);
  elapsed(30_000);
  assert.equal(refreshes(), 1);
  elapsed(300_000);
  assert.equal(refreshes(), 2);
});

test("disk errors never put the request's private path into diagnostics", () => {
  const lines: string[] = [];
  droppedRequestLog(line => lines.push(line)).unanswered("user.attachment", full);
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /ENOSPC/);
  assert.doesNotMatch(lines[0]!, /private path/);
});
