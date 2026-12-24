import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EngineClient } from "../../engine-client";
import { EngineSupervisor } from "../../engine-supervisor";
import { RepositoryGraphJobs } from "../../repository-graph-jobs";
import { analyzeRepositoryGraph } from "../../repository-graph/analysis";
import { ENGINE_MEMORY_LIMIT, heldMemory, ownEngine, parseStatus, parseTop, wasUnfinished } from "..";

const settle = () => new Promise(resolve => setImmediate(resolve));

function scratch(t: { after: (run: () => void) => void }): string {
  const directory = mkdtempSync(join(tmpdir(), "gt-limits-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** A supervisor over real processes that only wait, so an ended one is really gone. */
function supervised(directory: string, held: () => number | undefined) {
  const binary = join(directory, "engine");
  writeFileSync(binary, "engine", { mode: 0o700 });
  const children: ChildProcess[] = [];
  const running = () => children.filter(child => child.exitCode == null && child.signalCode == null);
  const supervisor = new EngineSupervisor({
    env: { GRANTTAP_ENGINE_ENABLED: "1", GRANTTAP_ENGINE_BINARY: binary,
      GRANTTAP_ENGINE_SHA256: createHash("sha256").update("engine").digest("hex") },
    socketPath: join(directory, "engine.sock"),
    client: { close() {}, async request() {
      if (running().length === 0) throw new Error("not started");
      return { operation: "engine.pong", engine_version: "0.1.10" };
    } } as never,
    launch: () => {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      children.push(child);
      return child;
    },
    heldMemory: async () => held(),
  });
  return { supervisor, children, running };
}

test("an analysis that outlives its time is ended before the next one starts", { skip: process.platform === "win32" }, async t => {
  const socketPath = join(scratch(t), "e.sock");
  const server = createServer(() => { /* An Engine that never answers. */ });
  await new Promise<void>(resolve => server.listen(socketPath, resolve));
  t.after(() => server.close());
  const order: string[] = [];
  ownEngine(async () => { order.push("started afresh"); });
  t.after(() => ownEngine(undefined));
  const client = new EngineClient({ socketPath });
  t.after(() => client.close());
  const jobs = new RepositoryGraphJobs<object>(Date.now, 1, 1, 8, undefined, wasUnfinished);
  jobs.read("huge", () => analyzeRepositoryGraph(client, "project", "huge", 60));
  const next = jobs.refresh("small", async () => { order.push("next analysis"); return {}; });
  await next;
  assert.deepEqual(order, ["started afresh", "next analysis"]);
});

test("an analysis the Engine never finishes is tried less and less often, and a finished one starts over", async () => {
  let now = 0, runs = 0, answer: object = {};
  const lost = new WeakSet<object>();
  const hour = 3_600_000;
  const jobs = new RepositoryGraphJobs<object>(() => now, 120_000, 300_000, 32, undefined, value => lost.has(value));
  const read = async () => { jobs.read("key", async () => { runs++; return answer; }); await settle(); };
  lost.add(answer);
  const waits: number[] = [];
  for (let attempt = 0; attempt < 9; attempt++) {
    const before = runs, from = now;
    while (runs === before) { now += 60_000; await read(); }
    waits.push(now - from);
  }
  assert.deepEqual(waits.slice(1, 5), [300_000, 600_000, 1_200_000, 2_400_000]);
  assert.equal(waits.at(-1), 6 * hour);
  answer = {};
  now += 6 * hour; await read();
  const finished = runs;
  now += 120_000; await read();
  assert.equal(runs, finished + 1, "a finished analysis is read again at the ordinary pace");
});

test("an Engine over its memory limit is started afresh, one below it is left alone", async t => {
  let held: number | undefined = ENGINE_MEMORY_LIMIT;
  const { supervisor, children, running } = supervised(scratch(t), () => held);
  t.after(() => supervisor.stop());
  assert.equal((await supervisor.ensureAvailable()).state, "healthy");
  await supervisor.ensureAvailable();
  held = undefined;
  await supervisor.ensureAvailable();
  assert.equal(children.length, 1, "an unknown size is not a reason to stop it");
  held = ENGINE_MEMORY_LIMIT + 1;
  assert.equal((await supervisor.ensureAvailable()).state, "healthy");
  assert.equal(children.length, 2);
  assert.deepEqual(running(), [children[1]], "the first one is gone before the second takes its socket");
  assert.equal((await supervisor.restart())?.state, "healthy");
  assert.deepEqual(running(), [children[2]]);
});

test("held memory counts pages that were swapped out", async () => {
  assert.equal(parseTop("Processes: 900 total\nPhysMem: 23G used\n\nMEM\n68G+\n"), 68 * 1_024 ** 3);
  assert.equal(parseTop("MEM \n1536M\n"), 1_536 * 1_024 ** 2);
  assert.equal(parseTop(""), undefined);
  assert.equal(parseStatus("Name:\tengine\nVmRSS:\t  2048 kB\nVmSwap:\t 1024 kB\n"), 3_072 * 1_024);
  assert.equal(parseStatus(""), undefined);
  if (process.platform === "darwin" || process.platform === "linux") {
    const own = await heldMemory(process.pid);
    assert.ok(own !== undefined && own > 10 * 1_024 ** 2 && own < 8 * 1_024 ** 3, `${own}`);
  }
});
