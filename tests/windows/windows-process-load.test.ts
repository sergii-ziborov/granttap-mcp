import assert from "node:assert/strict";
import test from "node:test";
import { attributeProcesses } from "../../apps/bridge/src/machine-load/host/process-sampler";
import { createWindowsProcessSampler } from "../../apps/bridge/src/machine-load/host/windows-process-reader";

test("Windows agents and their descendants contribute process counts and load", () => {
  const codex = String.raw`C:\Program Files\Codex\codex.exe`;
  const shell = String.raw`C:\Windows\System32\cmd.exe`;
  const node = String.raw`C:\Program Files\nodejs\node.exe`;
  const claudeScript = String.raw`C:\Users\Test User\node_modules\claude.js`;
  const processes = attributeProcesses([
    { pid: 11, ppid: 1, cpuPercent: 35, rssBytes: 50_000, executable: codex, command: `"${codex}" resume` },
    { pid: 12, ppid: 11, cpuPercent: 15, rssBytes: 10_000, executable: shell, command: `"${shell}" /c test` },
    { pid: 13, ppid: 1, cpuPercent: 10, rssBytes: 20_000, executable: node, command: `"${node}" "${claudeScript}"` },
  ]);
  assert.equal(processes.codex?.processes, 2);
  assert.equal(processes.codex?.cpuPercent, 50);
  assert.equal(processes.codex?.memoryBytes, 60_000);
  assert.equal(processes.claude?.processes, 1);
});

test("Windows snapshot measures time between samples and rejects a recycled parent PID", async () => {
  const started = "2026-01-01T00:00:00.0000000Z";
  let time = Date.parse(started) + 10_000;
  let cpuTimeMs = 1_000;
  const read = async () => JSON.stringify([
    { pid: 7, ppid: 8, executable: "codex.exe", command: null, cpuTimeMs, rssBytes: 2048, started },
    { pid: 8, ppid: 0, executable: "node.exe", cpuTimeMs: 20, rssBytes: 1024,
      started: "2026-01-01T00:00:05Z" },
  ]);
  const sample = createWindowsProcessSampler(read, () => time);
  const first = (await sample())[0];
  assert.equal(first?.cpuPercent, 10);
  assert.equal(first?.command, "codex.exe");
  assert.equal(first?.ppid, undefined);
  time += 2_000;
  cpuTimeMs += 700;
  const second = (await sample())[0];
  assert.equal(second?.cpuPercent, 35);
  assert.equal(second?.elapsedMs, 12_000);
  assert.equal(second?.rssBytes, 2048);
});
