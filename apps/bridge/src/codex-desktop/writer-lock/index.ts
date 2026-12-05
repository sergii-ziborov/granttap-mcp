/**
 * Whether another Codex process holds a chat as its writer. A Codex process that has a chat loaded keeps
 * `<Codex home>/thread-writer-locks/<chat>.lock` locked, and `codex exec resume` then refuses the chat ("already
 * has an active writer"). The Codex app in ChatGPT 158 (its CLI 0.171) serves no local socket to hand a message
 * to, so a phone message to a chat it holds waits until it lets go: on 3 December 2026 every phone message to
 * two Codex chats the app had resumed at its start was refused within two seconds instead.
 *
 * macOS `lockf -s -k -n -t 0` tries the lock and lets go of it at once; it neither creates nor removes the file.
 * Elsewhere, or when the try cannot run, the chat counts as free and the CLI's own refusal stands.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { codexHome } from '../socket-path';

const LOCKF = '/usr/bin/lockf';
const HELD = 75;
/** While a turn runs, the queue does not need to check the writer on every pass. */
const REUSE_MS = 15_000;
const IDLE_REUSE_MS = 2_000;
const SAFE_ID = /^[A-Za-z0-9-]{8,128}$/;

export type LockProbe = (path: string) => boolean;

function lockfHeld(path: string): boolean {
  const run = spawnSync(LOCKF, ['-s', '-k', '-n', '-t', '0', path, '/usr/bin/true'], { timeout: 2_000, stdio: 'ignore' });
  return run.status === HELD;
}

const answers = new Map<string, { at: number; held: boolean }>();
const told = new Set<string>();

/** Whether the Codex app (or any other Codex process) holds this chat now. */
export function codexChatHeldElsewhere(sessionId: string, options: {
  idle?: boolean; now?: number; probe?: LockProbe; available?: boolean;
} = {}): boolean {
  const { idle, now = Date.now(), probe = lockfHeld,
    available = process.platform === 'darwin' && existsSync(LOCKF) } = options;
  if (!available || !SAFE_ID.test(sessionId)) return false;
  const known = answers.get(sessionId);
  const reuseMs = idle ? IDLE_REUSE_MS : REUSE_MS;
  if (known && now - known.at >= 0 && now - known.at < reuseMs) return known.held;
  const path = join(codexHome(), 'thread-writer-locks', `${sessionId}.lock`);
  let held = false;
  try { held = existsSync(path) && probe(path); } catch { held = false; }
  answers.set(sessionId, { at: now, held });
  if (answers.size > 256) answers.delete(answers.keys().next().value!);
  if (held && !told.has(sessionId)) {
    told.add(sessionId);
    process.stderr.write(`[codex] chat ${sessionId.slice(0, 8)}: the Codex app has this chat open and holds it; `
      + 'its phone messages wait until the app lets go of it.\n');
  }
  if (!held) told.delete(sessionId);
  return held;
}

/** Test seam: forget what was read. */
export function forgetCodexChatHolds(): void {
  answers.clear();
  told.clear();
}
