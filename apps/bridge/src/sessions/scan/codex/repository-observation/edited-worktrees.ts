import { closeSync, openSync, readSync, type Stats } from "node:fs";
import { dirname, resolve } from "node:path";
import { sensitivePath } from "../../../support/edit-stats";
import { repositoryRootOf } from "../../../support/repository-checkout";

const CHUNK = 256 * 1024;
const MAX_LINE = 1024 * 1024;
const INITIAL_WINDOW = 32 * 1024 * 1024;
const MAX_WORKTREES = 12;
const MARKER = Buffer.from("FileChange");

type Scan = {
  dev: number;
  ino: number;
  cwd: string;
  position: number;
  mtime: number;
  discardLine: boolean;
  carry: Buffer;
  roots: Set<string>;
};
const scans = new Map<string, Scan>();

function recordLine(line: Buffer, scan: Scan): void {
  if (!line.includes(MARKER)) return;
  let row;
  try { row = JSON.parse(line.toString("utf8")); } catch { return; }
  const item = row?.payload?.item;
  if (row?.type !== "event_msg" || row.payload?.type !== "item_completed"
    || item?.type !== "FileChange" || item.status !== "completed"
    || !item.changes || Array.isArray(item.changes) || typeof item.changes !== "object") return;
  for (const path of Object.keys(item.changes)) {
    if (!path || path.length > 1024 || sensitivePath(path)) continue;
    const root = repositoryRootOf(dirname(resolve(scan.cwd, path)));
    if (!root || root.length > 1024) continue;
    scan.roots.delete(root);
    scan.roots.add(root);
    if (scan.roots.size > MAX_WORKTREES) scan.roots.delete(scan.roots.values().next().value!);
  }
}

function consume(buffer: Buffer, scan: Scan): void {
  let offset = 0;
  for (let end = buffer.indexOf(10); end >= 0; end = buffer.indexOf(10, offset)) {
    if (!scan.discardLine && scan.carry.length + end - offset <= MAX_LINE) {
      const part = buffer.subarray(offset, end);
      recordLine(scan.carry.length ? Buffer.concat([scan.carry, part]) : part, scan);
    }
    scan.discardLine = false;
    scan.carry = Buffer.alloc(0);
    offset = end + 1;
  }
  if (scan.carry.length + buffer.length - offset > MAX_LINE) {
    scan.discardLine = true;
    scan.carry = Buffer.alloc(0);
  }
  if (!scan.discardLine && offset < buffer.length) {
    scan.carry = Buffer.concat([scan.carry, buffer.subarray(offset)]);
  }
}

/** Read complete native edit results independently of the chat summary.
 * A new rollout is bounded, and subsequent refreshes read only its appended bytes.
 */
export function scanCodexEditedWorktrees(file: string, stat: Stats, cwd: string): string[] {
  if (repositoryRootOf(cwd)) return [];
  const known = scans.get(file);
  const resume = known?.cwd === cwd && known.dev === stat.dev && known.ino === stat.ino
    && (known.position < stat.size || (known.position === stat.size && known.mtime === stat.mtimeMs));
  const start = Math.max(0, stat.size - INITIAL_WINDOW);
  const scan: Scan = resume ? known : {
    dev: stat.dev, ino: stat.ino, cwd, position: start, mtime: stat.mtimeMs,
    discardLine: start > 0, carry: Buffer.alloc(0), roots: new Set(),
  };
  if (scan.position < stat.size) {
    let fd: number | undefined;
    try {
      fd = openSync(file, "r");
      const buffer = Buffer.allocUnsafe(CHUNK);
      while (scan.position < stat.size) {
        const length = Math.min(CHUNK, stat.size - scan.position);
        const read = readSync(fd, buffer, 0, length, scan.position);
        if (!read) break;
        consume(buffer.subarray(0, read), scan);
        scan.position += read;
      }
      scan.mtime = stat.mtimeMs;
    } catch {
      // Return complete results observed so far.
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  scans.delete(file);
  scans.set(file, scan);
  if (scans.size > 128) scans.delete(scans.keys().next().value!);
  return [...scan.roots];
}
