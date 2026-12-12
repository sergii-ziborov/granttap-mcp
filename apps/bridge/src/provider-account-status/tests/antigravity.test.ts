import assert from "node:assert/strict";
import test from "node:test";
import { cachedAntigravityUsage, projectAntigravityUsage } from "../index";

const NOW = Date.parse("2026-12-12T08:30:00Z");

// The shape `agy usage --json` printed on 2026-12-12 (Antigravity CLI 1.5.29), descriptions shortened.
const OUTPUT = JSON.stringify({ conversation_id: "", status: "SUCCESS", response: "Gemini Models\t...",
  usage: { total_tokens: 0 }, command: { name: "usage", data: { description: "Models share limits.", groups: [
    { name: "Gemini Models", description: "Gemini 4 Neon, Gemini 4 Carbon", buckets: [
      { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.9343743920326233,
        reset_time: "2026-12-13T19:11:11Z" },
      { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.9673407077789307,
        reset_time: "2026-12-12T13:28:03Z" }] },
    { name: "Claude and GPT models", description: "Claude Opus 5.5, Claude Sonnet 5.5", buckets: [
      { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1 },
      { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1 }] }] } } });

test("2026-12-12: Antigravity's own quota reaches the phone, which said no limits had arrived", () => {
  assert.deepEqual(projectAntigravityUsage(OUTPUT, NOW), [
    { provider: "antigravity", limitId: "antigravity", observedAt: NOW, windows: [
      { id: "secondary", usedPercent: 6.6, windowMinutes: 10_080, resetsAt: Date.parse("2026-12-13T19:11:11Z") },
      { id: "primary", usedPercent: 3.3, windowMinutes: 300, resetsAt: Date.parse("2026-12-12T13:28:03Z") }] },
    { provider: "antigravity", limitId: "antigravity:model:claude-and-gpt-models", label: "Claude and GPT models",
      observedAt: NOW, windows: [
        { id: "secondary", usedPercent: 0, windowMinutes: 10_080, resetsAt: NOW + 10_080 * 60_000 },
        { id: "primary", usedPercent: 0, windowMinutes: 300, resetsAt: NOW + 300 * 60_000 }] }]);
});

test("a used limit without a reset, unknown windows and malformed output stay unreported", () => {
  const group = (bucket: object) => JSON.stringify({ command: { data: { groups: [{ name: "Gemini Models", buckets: [bucket] }] } } });
  assert.deepEqual(projectAntigravityUsage(group({ window: "5h", remaining_fraction: 0.5 }), NOW), []);
  assert.deepEqual(projectAntigravityUsage(group({ window: "daily", remaining_fraction: 1 }), NOW), []);
  assert.deepEqual(projectAntigravityUsage(group({ window: "5h", remaining_fraction: 1.5 }), NOW), []);
  assert.deepEqual(projectAntigravityUsage(group({ window: "5h", remaining_fraction: 0.2,
    reset_time: "2026-12-12T08:00:00Z" }), NOW), []);
  assert.deepEqual(projectAntigravityUsage("Not authenticated. Please log in.", NOW), []);
  assert.deepEqual(projectAntigravityUsage(JSON.stringify({ command: { data: {} } }), NOW), []);
});

test("the CLI is read at most every two minutes and an old reading expires", async () => {
  let now = NOW;
  let reads = 0;
  const env = { ...process.env, GRANTTAP_ANTIGRAVITY_BIN: process.execPath };
  const read = async () => { reads++; return OUTPUT; };
  assert.deepEqual(cachedAntigravityUsage(env, read, () => now), []);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cachedAntigravityUsage(env, read, () => now).length, 2);
  now += 60_000;
  cachedAntigravityUsage(env, read, () => now);
  assert.equal(reads, 1);
  now += 11 * 60_000;
  const failing = async () => { reads++; return ""; };
  assert.deepEqual(cachedAntigravityUsage(env, failing, () => now), []);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.deepEqual(cachedAntigravityUsage(env, failing, () => now), []);
  assert.deepEqual(cachedAntigravityUsage({ ...env, GRANTTAP_ANTIGRAVITY_BIN: "/nonexistent/agy", PATH: "/nonexistent" },
    read, () => now), []);
});
