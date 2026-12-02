import { closeSync, openSync, readSync } from "node:fs";

/** The settings a rollout's `turn_context` row carries that a chat shows: model, effort and sandbox. */
export type CodexTurnSettings = { model?: unknown; effort?: unknown; reasoning_effort?: unknown; sandbox_policy?: { type?: unknown } };

const MARK = '"type":"turn_context"';
const CHUNK = 1024 * 1024;
/** How far back a rollout is searched the first time; a longer one with no settings row shows none. */
const BACKWARD_LIMIT = 96 * 1024 * 1024;
/** Per rollout: where the last read stopped (after a whole line) and the latest settings found up to there. */
const remembered = new Map<string, { scannedTo: number; latest?: CodexTurnSettings }>();

function settingsOf(line: string): CodexTurnSettings | undefined {
  try {
    const row = JSON.parse(line);
    if (row?.type !== "turn_context" || !row.payload || typeof row.payload !== "object") return undefined;
    const { model, effort, reasoning_effort, sandbox_policy } = row.payload;
    return { model, effort, reasoning_effort, sandbox_policy: { type: sandbox_policy?.type } };
  } catch { return undefined; }
}

/** The last settings row among whole lines of `text`. */
function lastIn(text: string): CodexTurnSettings | undefined {
  for (let at = text.lastIndexOf(MARK); at >= 0; at = at > 0 ? text.lastIndexOf(MARK, at - 1) : -1) {
    const start = text.lastIndexOf("\n", at) + 1;
    const end = text.indexOf("\n", at);
    const found = settingsOf(text.slice(start, end < 0 ? undefined : end));
    if (found) return found;
  }
  return undefined;
}

/** Back from `end` a megabyte at a time until a settings row turns up; a line cut by a chunk joins the next. */
function scanBackward(fd: number, end: number): CodexTurnSettings | undefined {
  let carry = "";
  for (let position = end; position > 0 && end - position < BACKWARD_LIMIT;) {
    const start = Math.max(0, position - CHUNK);
    const buffer = Buffer.alloc(position - start);
    readSync(fd, buffer, 0, buffer.length, start);
    const text = buffer.toString("utf8") + carry;
    const firstBreak = start > 0 ? text.indexOf("\n") : -1;
    const whole = start > 0 ? (firstBreak < 0 ? "" : text.slice(firstBreak + 1)) : text;
    const found = lastIn(whole);
    if (found) return found;
    carry = start > 0 ? (firstBreak < 0 ? text : text.slice(0, firstBreak + 1)) : "";
    position = start;
  }
  return undefined;
}

/** Forward over what was appended since `from`; returns the latest row there and where the whole lines end. */
function scanForward(fd: number, from: number, size: number): { latest?: CodexTurnSettings; end: number } {
  let latest: CodexTurnSettings | undefined;
  let position = from, carry = "";
  while (position < size) {
    const buffer = Buffer.alloc(Math.min(CHUNK, size - position));
    const read = readSync(fd, buffer, 0, buffer.length, position);
    if (read <= 0) break;
    position += read;
    const text = carry + buffer.subarray(0, read).toString("utf8");
    const lastBreak = text.lastIndexOf("\n");
    latest = lastIn(text.slice(0, lastBreak + 1)) ?? latest;
    carry = text.slice(lastBreak + 1);
  }
  return { latest, end: position - Buffer.byteLength(carry) };
}

/**
 * A Codex chat's latest settings row, wherever it is in its rollout. Rollouts reach tens of megabytes (one of 60 MB
 * had its last row 14 MB before the end and its first past the 128 KB head), so the summary window showed no model
 * or effort. The first look searches back from the end; later ones read only what was appended since.
 */
export function latestCodexTurnSettings(path: string, size: number): CodexTurnSettings | undefined {
  const known = remembered.get(path);
  if (known && known.scannedTo === size) return known.latest;
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    let latest: CodexTurnSettings | undefined, scannedTo = size;
    if (known && known.scannedTo < size) {
      const forward = scanForward(fd, known.scannedTo, size);
      latest = forward.latest ?? known.latest;
      scannedTo = forward.end;
    } else {
      latest = scanBackward(fd, size);
    }
    remembered.delete(path);
    remembered.set(path, { scannedTo, latest });
    while (remembered.size > 512) remembered.delete(remembered.keys().next().value!);
    return latest;
  } catch {
    return known?.latest;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
