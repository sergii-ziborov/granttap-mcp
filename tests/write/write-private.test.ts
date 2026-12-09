import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { replaceFile, writePrivateFile, type ReplaceOps } from "../../apps/bridge/src/config/access/write-private";

test("writePrivateFile replaces an existing file so Windows connect can save twice", () => {
  const root = mkdtempSync(join(tmpdir(), "granttap-write-private-"));
  const path = join(root, "mcp-oauth.json");
  try {
    writePrivateFile(path, '{"clients":{}}\n');
    writePrivateFile(path, '{"clients":{"cursor":{"client_id":"1"}}}\n');
    assert.equal(readFileSync(path, "utf8"), '{"clients":{"cursor":{"client_id":"1"}}}\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function held(code: string): Error {
  return Object.assign(new Error(code), { code });
}

/** A file system whose rename fails `refusals` times, recording every step. */
function fakeFiles(refusals: number, code = "EPERM"): { ops: ReplaceOps; steps: string[] } {
  const steps: string[] = [];
  let left = refusals;
  return {
    steps,
    ops: {
      rename: (from, to) => {
        steps.push(`rename ${from} ${to}`);
        if (left-- > 0) throw held(code);
      },
      unlink: (path) => { steps.push(`unlink ${path}`); },
      exists: () => true,
      pause: (ms) => { steps.push(`pause ${ms}`); },
    },
  };
}

// 2026-12-09: the PC deleted config.json before each save, and every chat's Auto allow read "Ask for approval".
test("on Windows the settings file is never deleted while another program holds it for a moment", () => {
  const { ops, steps } = fakeFiles(2);
  replaceFile("new", "config.json", "win32", ops);
  assert.deepEqual(steps, [
    "rename new config.json", "pause 25", "rename new config.json", "pause 50", "rename new config.json",
  ]);
});

test("a file still held after about a second is replaced the old way rather than the change lost", () => {
  const { ops, steps } = fakeFiles(10, "EBUSY");
  replaceFile("new", "config.json", "win32", ops);
  assert.equal(steps.filter((step) => step.startsWith("pause")).length, 9);
  assert.deepEqual(steps.slice(-2), ["unlink config.json", "rename new config.json"]);
});

test("only Windows' file-in-use answers are retried", () => {
  assert.throws(() => replaceFile("new", "config.json", "win32", fakeFiles(1, "ENOSPC").ops), /ENOSPC/);
  const posix = fakeFiles(1);
  assert.throws(() => replaceFile("new", "config.json", "darwin", posix.ops), /EPERM/);
  assert.deepEqual(posix.steps, ["rename new config.json"]);
});
