import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

const MAX_LEVELS = 64;

function stamp(path: string): string {
  try {
    const stat = statSync(path, { bigint: true });
    return `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  } catch { return "-"; }
}

function text(path: string): string | undefined {
  try { return readFileSync(path, "utf8").trim(); } catch { return undefined; }
}

/** The Git folder of a checkout: `.git` itself, or the folder a linked worktree's `.git` file names. */
function gitFolder(entry: string): string | undefined {
  try {
    if (statSync(entry).isDirectory()) return entry;
    const named = text(entry)?.match(/^gitdir: (.+)$/)?.[1];
    return named ? resolve(dirname(entry), named) : undefined;
  } catch { return undefined; }
}

/**
 * Everything a repository's facts are read from: which checkout the folder is in, what is checked out,
 * its commit and its remotes. Two equal fingerprints mean Git would give the same facts again.
 * `undefined` when that cannot be told from the files, such as in a bare repository.
 */
export function checkoutFingerprint(cwd: string): string | undefined {
  if (!isAbsolute(cwd) || cwd.includes("\0")) return undefined;
  const settings = stamp(join(homedir(), ".gitconfig"));
  let folder = cwd;
  for (let level = 0; level < MAX_LEVELS; level++) {
    const entry = join(folder, ".git");
    if (existsSync(entry)) return repositoryFingerprint(folder, entry, settings);
    // Git also answers inside a bare repository, which has no `.git` entry.
    if (existsSync(join(folder, "HEAD")) && existsSync(join(folder, "objects"))) return undefined;
    const parent = dirname(folder);
    if (parent === folder) return `none\n${existsSync(cwd)}\n${settings}`;
    folder = parent;
  }
  return undefined;
}

function repositoryFingerprint(root: string, entry: string, settings: string): string | undefined {
  const own = gitFolder(entry);
  const head = own ? text(join(own, "HEAD")) : undefined;
  if (!own || !head) return undefined;
  const common = text(join(own, "commondir"));
  const shared = common ? resolve(own, common) : own;
  // A reftable repository keeps its branches elsewhere.
  if (existsSync(join(shared, "reftable"))) return undefined;
  const reference = head.match(/^ref: (refs\/.+)$/)?.[1];
  return [root, own, head, reference ? text(join(shared, reference)) ?? "-" : "",
    stamp(join(shared, "packed-refs")), stamp(join(shared, "config")), stamp(join(own, "config.worktree")),
    settings].join("\n");
}
