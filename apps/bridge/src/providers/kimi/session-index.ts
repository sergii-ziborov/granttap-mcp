import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { kimiHome } from "./binary";
import { kimiSessionId } from "./events";

const maxTailBytes = 1024 * 1024;

type Entry = { sessionId: string; workDir: string };

function same(left: string, right: string): boolean {
  const real = (path: string) => { try { return realpathSync(path); } catch { return resolve(path); } };
  return real(left) === real(right);
}

/** The bounded tail of Kimi Code's append-only `session_index.jsonl`; a session's line names its folder. */
export function kimiIndexEntries(env: NodeJS.ProcessEnv = process.env): Entry[] {
  let file: number;
  try { file = openSync(join(kimiHome(env), "session_index.jsonl"), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); }
  catch { return []; }
  try {
    const stat = fstatSync(file);
    if (!stat.isFile()) return [];
    const start = Math.max(0, stat.size - maxTailBytes);
    const buffer = Buffer.alloc(Math.min(stat.size, maxTailBytes));
    const count = readSync(file, buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8", 0, count).split("\n");
    if (start > 0) lines.shift();
    return lines.flatMap(line => {
      try {
        const value = JSON.parse(line);
        return kimiSessionId.safeParse(value?.sessionId).success && typeof value.workDir === "string" && !value.deleted
          ? [{ sessionId: value.sessionId as string, workDir: value.workDir as string }] : [];
      } catch { return []; }
    });
  } catch { return []; } finally { closeSync(file); }
}

/**
 * Print mode names its session only in its last line. Kimi Code records a new session in its index as soon as it
 * opens it, so a session that appears for this folder after launch is the run's own, unless two appear at once.
 */
export function newKimiSessionWatcher(cwd: string, env: NodeJS.ProcessEnv = process.env) {
  const before = new Set(kimiIndexEntries(env).map(entry => entry.sessionId));
  return (): string | undefined => {
    const fresh = [...new Set(kimiIndexEntries(env).filter(entry => !before.has(entry.sessionId) && same(entry.workDir, cwd))
      .map(entry => entry.sessionId))];
    return fresh.length === 1 ? fresh[0] : undefined;
  };
}
