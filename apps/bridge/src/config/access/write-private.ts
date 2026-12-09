import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** What Windows answers while another program (a reader, an antivirus scan) holds the file for a moment. */
const HELD = new Set(["EPERM", "EACCES", "EBUSY"]);
const ATTEMPTS = 10;
const PAUSE_MS = 25;
const sleeper = new Int32Array(new SharedArrayBuffer(4));

export type ReplaceOps = {
  rename(from: string, to: string): void;
  unlink(path: string): void;
  exists(path: string): boolean;
  pause(ms: number): void;
};

const fileOps: ReplaceOps = {
  rename: renameSync,
  unlink: unlinkSync,
  exists: existsSync,
  pause: (ms) => { Atomics.wait(sleeper, 0, 0, ms); },
};

/** Write ~/.granttap files so a reader sees the old file or the new one, never neither. */
export function writePrivateFile(path: string, contents: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(temporary, contents, { mode: 0o600 });
    replaceFile(temporary, path);
    if (process.platform !== "win32") chmodSync(path, 0o600);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

/**
 * Put `from` in `path`'s place in one step.
 *
 * 2026-12-09: on Windows the old file was deleted before the new one took its place. Every
 * GrantTap process on the PC reads config.json; one that read in that gap got the defaults
 * ("Ask for approval" for every chat), and one that saved in it wrote them back, so the chats'
 * Auto allow levels and access kept resetting. A Windows rename replaces the file itself and
 * refuses only while another program holds it, so it is retried for about a second first.
 */
export function replaceFile(from: string, path: string, platform = process.platform, ops: ReplaceOps = fileOps): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      ops.rename(from, path);
      return;
    } catch (error) {
      if (platform !== "win32" || !HELD.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      if (attempt < ATTEMPTS) {
        ops.pause(PAUSE_MS * attempt);
        continue;
      }
      // Still held: saving the change matters more than the moment without a file.
      if (ops.exists(path)) ops.unlink(path);
      ops.rename(from, path);
      return;
    }
  }
}
