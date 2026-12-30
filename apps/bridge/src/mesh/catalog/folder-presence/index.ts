/**
 * Whether the folders this computer offers in its Meshes are still there. A folder counts as gone only when the
 * system says so: one that cannot be read, or does not answer in time, is left as it was.
 */
import { statSync } from "node:fs";
import { stat } from "node:fs/promises";

/** By path: there (`true`) or gone (`false`). A folder nothing is known about is absent. */
export type FolderPresence = ReadonlyMap<string, boolean>;

const ANSWER_MS = 1_500;
/** A disk that does not answer is asked once, not again on every reading. */
const asking = new Map<string, Promise<boolean | undefined>>();

function saysGone(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export function folderGone(path: string): boolean {
  try {
    return !statSync(path).isDirectory();
  } catch (error) {
    return saysGone(error);
  }
}

function ask(path: string): Promise<boolean | undefined> {
  const active = asking.get(path);
  if (active) return active;
  const answer = stat(path).then(entry => entry.isDirectory(), error => saysGone(error) ? false : undefined)
    .finally(() => { asking.delete(path); });
  asking.set(path, answer);
  return answer;
}

export async function readFolderPresence(paths: Iterable<string>, answerMs = ANSWER_MS): Promise<FolderPresence> {
  const known = new Map<string, boolean>();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>(resolve => { timer = setTimeout(resolve, answerMs); });
  const all = Promise.all([...new Set(paths)].map(async path => {
    const there = await ask(path);
    if (there !== undefined) known.set(path, there);
  })).then(() => {});
  await Promise.race([all, late]);
  clearTimeout(timer);
  // What answers after the limit belongs to the next reading.
  return new Map(known);
}
