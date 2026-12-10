import { statSync } from "node:fs";
import { dirname } from "node:path";

const told = new Set<string>();

function isFolder(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

/** The closest folder at or above `path` that exists; the file system root at worst. */
function closestExistingFolder(path: string): string {
  let current = path;
  while (!isFolder(current)) {
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
  return current;
}

/**
 * A chat continues in the folder its agent was last in. When that folder is gone (a cleaned
 * temporary folder, a removed worktree), the provider cannot even be started there and every
 * message to the chat would fail the same way, so the turn runs in the closest folder above it
 * that still exists. The agents find the conversation by its id from any folder.
 */
export function inExistingFolder<T extends { sessionId: string; cwd?: string | null }>(chat: T): T {
  if (!chat.cwd || isFolder(chat.cwd)) return chat;
  const cwd = closestExistingFolder(chat.cwd);
  if (!told.has(`${chat.sessionId}\n${chat.cwd}`)) {
    told.add(`${chat.sessionId}\n${chat.cwd}`);
    process.stderr.write(`[monitor] The folder chat ${chat.sessionId.slice(0, 8)} was last in (${chat.cwd}) no longer exists; `
      + `its turns run in ${cwd}.\n`);
  }
  return { ...chat, cwd };
}
