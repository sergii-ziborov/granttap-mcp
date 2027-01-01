import assert from "node:assert/strict";
import test from "node:test";
import { RepositoryGraphJobs } from "../../apps/bridge/src/engine/runtime/repository-graph-jobs";

test("repository analyses run one at a time and reuse only fresh results", async () => {
  let now = 0;
  let finishFirst: (value: string) => void = () => undefined;
  let finishSecond: (value: string) => void = () => undefined;
  const first = new Promise<string>((resolve) => { finishFirst = resolve; });
  const second = new Promise<string>((resolve) => { finishSecond = resolve; });
  const jobs = new RepositoryGraphJobs<string>(() => now, 100, 500);
  let started = 0;
  assert.equal(jobs.read("first", () => { started++; return first; }), undefined);
  assert.equal(jobs.read("first", () => { started++; return first; }), undefined);
  assert.equal(jobs.read("second", () => { started++; return second; }), undefined);
  assert.equal(started, 1);
  finishFirst("graph-1");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, 2);
  assert.equal(jobs.read("first", async () => "wrong"), "graph-1");
  finishSecond("graph-2");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(jobs.read("second", async () => "wrong"), "graph-2");
  now = 101;
  assert.equal(jobs.read("first", async () => "graph-1-new"), "graph-1");
  assert.equal(jobs.read("first", async () => "wrong"), "graph-1");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(jobs.read("first", async () => "wrong"), "graph-1-new");
});

test("failed analysis backs off and bounded queue retries later", async () => {
  let now = 0;
  let finish: (value: string) => void = () => undefined;
  const blocked = new Promise<string>((resolve) => { finish = resolve; });
  const jobs = new RepositoryGraphJobs<string>(() => now, 100, 500, 1);
  let attempts = 0;
  jobs.read("running", () => blocked);
  jobs.read("queued", async () => "queued-result");
  assert.equal(jobs.read("overflow", async () => "overflow-result"), undefined);
  finish("ready");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(jobs.read("overflow", async () => { attempts++; return undefined; }), undefined);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 1);
  now = 499;
  jobs.read("overflow", async () => { attempts++; return "ready"; });
  assert.equal(attempts, 1);
  now = 500;
  jobs.read("overflow", async () => { attempts++; return "ready"; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 2);
  assert.equal(jobs.read("overflow", async () => "wrong"), "ready");
});

test("recent Project analysis goes ahead of older queued Projects", async () => {
  let finish: (value: string) => void = () => undefined;
  const blocked = new Promise<string>((resolve) => { finish = resolve; });
  const jobs = new RepositoryGraphJobs<string>();
  const order: string[] = [];
  jobs.read("running", () => blocked);
  jobs.read("old", async () => { order.push("old"); return "old"; }, 1);
  jobs.read("recent", async () => { order.push("recent"); return "recent"; }, 10);
  finish("running");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ["recent", "old"]);
});

test("an active Project can enter a full queue ahead of stale background Projects", async () => {
  let release!: (value: string) => void;
  const held = new Promise<string>(resolve => { release = resolve; });
  const jobs = new RepositoryGraphJobs<string>(() => 0, 100, 500, 1);
  const started: string[] = [];
  jobs.read("running", () => held);
  jobs.read("stale", async () => { started.push("stale"); return "stale"; }, 1);
  jobs.read("active", async () => { started.push("active"); return "active"; }, 10);
  release("running");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, ["active"]);
  assert.equal(jobs.read("active", async () => "wrong"), "active");
});

test("background analysis rests in proportion to its work, and a commit does not make it due again", async () => {
  let now = 0, runs = 0;
  const jobs = new RepositoryGraphJobs<string>(() => now, 100, 500, 32, undefined, () => false, key => key.split("@")[0]!);
  const slow = async () => { runs++; now += 1_000; return `graph-${runs}`; };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  jobs.read("repo@a", slow);
  await settle();
  now += 29_999;
  assert.equal(jobs.read("repo@b", slow), "graph-1", "the earlier revision's map stays visible meanwhile");
  assert.equal(jobs.read("other@a", async () => "other"), undefined);
  await settle();
  assert.equal(runs, 1);
  assert.equal(await jobs.refresh("repo@b", slow), "graph-2", "a person's build never waits");
  now += 30_000;
  jobs.read("repo@c", slow);
  await settle();
  assert.equal(runs, 3);
});

test("a repository that never finishes keeps its growing wait through new commits", async () => {
  let now = 0, runs = 0;
  const jobs = new RepositoryGraphJobs<string>(() => now, 100, 500, 32, undefined, value => value === "lost", key => key.split("@")[0]!);
  const lost = async () => { runs++; return "lost"; };
  for (const [at, expected] of [[0, 1], [499, 1], [500, 2], [1_499, 2], [1_500, 3], [3_499, 3], [3_500, 4]] as const) {
    now = at;
    jobs.read(`repo@${at}`, lost);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(runs, expected, `at ${at}`);
  }
});
