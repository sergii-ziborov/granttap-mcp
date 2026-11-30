import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { teeStderrToFile, windowsGitNote, windowsMonitorLogPath } from "../../apps/bridge/src/install/windows-service";

test("the Windows monitor keeps what it says in a log file that turns over at its limit", () => {
  const dir = mkdtempSync(join(tmpdir(), "granttap-winlog-"));
  try {
    const path = windowsMonitorLogPath(dir);
    assert.equal(path, join(dir, "logs", "monitor.log"));
    const seen: string[] = [];
    const stream = new Writable({ write(chunk, _encoding, done) { seen.push(String(chunk)); done(); } }) as unknown as NodeJS.WriteStream;
    const undo = teeStderrToFile(path, stream, 200);
    stream.write("[monitor] relay connected\n");
    stream.write(Buffer.from("[monitor] Сергій's PC answered"));
    const first = readFileSync(path, "utf8");
    assert.match(first, /^\d{4}-\d\d-\d\dT[\d:.]+Z \[monitor\] relay connected\n/);
    assert.match(first, /Z \[monitor\] Сергій's PC answered\n$/, "a write without a newline still ends its line");
    assert.deepEqual(seen, ["[monitor] relay connected\n", "[monitor] Сергій's PC answered"], "the stream itself still gets every write");
    stream.write("x".repeat(150) + "\n");
    assert.ok(existsSync(`${path}.1`), "past the limit the old file moves aside");
    assert.match(readFileSync(`${path}.1`, "utf8"), /relay connected/);
    assert.match(readFileSync(path, "utf8"), /^\S+ x{150}\n$/);
    undo();
    stream.write("after undo\n");
    assert.doesNotMatch(readFileSync(path, "utf8"), /after undo/);
    assert.equal(seen.at(-1), "after undo\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("setup says when a Windows PC has no Git for Claude Code", () => {
  assert.match(windowsGitNote("win32", {}, () => false) ?? "", /Git for Windows is not installed.*git-scm\.com/);
  assert.equal(windowsGitNote("win32", {}, () => true), null);
  assert.equal(windowsGitNote("win32", { CLAUDE_CODE_GIT_BASH_PATH: "D:\\Git\\bin\\bash.exe" }, () => false), null);
  assert.equal(windowsGitNote("darwin", {}, () => false), null);
});
