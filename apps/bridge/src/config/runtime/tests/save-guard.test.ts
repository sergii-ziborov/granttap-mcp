import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { loadRuntimeConfig, saveRuntimeConfig } from "../index";

let directory: string;
let previous: string | undefined;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "granttap-config-guard-"));
  previous = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = directory;
});

afterEach(() => {
  if (previous === undefined) delete process.env.GRANTTAP_CONFIG_DIR;
  else process.env.GRANTTAP_CONFIG_DIR = previous;
  chmodSync(directory, 0o700);
  rmSync(directory, { recursive: true, force: true });
});

test("a settings file that cannot be read is never overwritten with defaults", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
  const path = join(directory, "config.json");
  writeFileSync(path, JSON.stringify({ autoAcceptBySession: { "chat-1": "full" } }));
  chmodSync(path, 0o000);
  const loaded = loadRuntimeConfig();
  assert.deepEqual(loaded.autoAcceptBySession, {}, "readers still get defaults");
  // Before, any writer merged its change into those defaults and reset every chat's approval rule.
  assert.throws(() => saveRuntimeConfig({ enginePath: "/opt/engine" }), /could not read its settings file/);
  loaded.autoAcceptBySession["chat-2"] = "ask";
  chmodSync(path, 0o600);
  assert.throws(() => saveRuntimeConfig(loaded), /could not read its settings file/,
    "defaults read while the file was unreadable are not saved once it is readable again");
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).autoAcceptBySession, { "chat-1": "full" });
});

test("a first save without a settings file and a save over a readable one still work", () => {
  saveRuntimeConfig({ autoAcceptBySession: { "chat-1": "full" } });
  const runtime = loadRuntimeConfig();
  runtime.autoAcceptBySession["chat-2"] = "except_push";
  saveRuntimeConfig(runtime);
  assert.deepEqual(loadRuntimeConfig().autoAcceptBySession, { "chat-1": "full", "chat-2": "except_push" });
});

test("a malformed settings file is replaced as before", () => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "config.json"), "{ not json");
  saveRuntimeConfig({ autoAcceptBySession: { "chat-1": "full" } });
  assert.deepEqual(loadRuntimeConfig().autoAcceptBySession, { "chat-1": "full" });
});
