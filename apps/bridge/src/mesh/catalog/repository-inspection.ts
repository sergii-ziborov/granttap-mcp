import { execFile } from "node:child_process";
import { canonicalRepositoryIdentity, sanitizedRepositoryRemote } from "../identity";
import { gitTimedOut } from "./repository-discovery/repository-facts";
import { createCheckoutFacts } from "./checkout-facts";
import { readFolderPresence } from "./folder-presence";
import type { RepositoryFacts } from ".";

let running = 0;
const waiting: Array<() => void> = [];
const pending = new Map<string, Promise<RepositoryFacts>>();

/**
 * Native read-only Git work stays bounded without blocking relay callbacks. An `urgent` read, one a
 * person is waiting for on the phone, goes ahead of the background readings and may take a third
 * slot: behind a queue of catalog and working-tree readings it came after the phone stopped waiting.
 */
export function readRepositoryGit(cwd: string, args: string[],
  options: { timeoutMs?: number; maxBuffer?: number; urgent?: boolean; onTimeout?: () => void } = {}): Promise<string | undefined> {
  return new Promise(resolve => {
    const run = () => {
      running++;
      const done = (error: Error | null, stdout = "") => {
        running--;
        waiting.shift()?.();
        if (error && gitTimedOut(error)) options.onTimeout?.();
        resolve(error ? undefined : stdout);
      };
      try {
        execFile("git", ["--no-optional-locks", "-C", cwd, ...args], {
          encoding: "utf8", timeout: options.timeoutMs ?? 2_000,
          maxBuffer: options.maxBuffer ?? 1024 * 1024, windowsHide: true,
        }, done);
      } catch { done(new Error("Repository command could not start")); }
    };
    if (running < (options.urgent ? 3 : 2)) run();
    else if (options.urgent) waiting.unshift(run);
    else waiting.push(run);
  });
}

async function inspect(cwd: string): Promise<RepositoryFacts> {
  let unanswered = false;
  const git = async (path: string, args: string[]): Promise<string | undefined> =>
    (await readRepositoryGit(path, args, { onTimeout: () => { unanswered = true; } }))?.trim() || undefined;
  const worktree = await git(cwd, ["rev-parse", "--show-toplevel"]);
  const root = worktree ?? cwd;
  const [rawRemote, revision, branch] = await Promise.all([
    git(root, ["remote", "get-url", "origin"]),
    git(root, ["rev-parse", "HEAD"]),
    git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
  ]);
  const gone = !worktree && (await readFolderPresence([cwd])).get(cwd) === false;
  return { root, worktree, revision, branch,
    baseRemote: rawRemote ? sanitizedRepositoryRemote(rawRemote) : undefined,
    canonicalRepositoryId: canonicalRepositoryIdentity(rawRemote, root),
    ...(unanswered ? { unanswered } : {}), ...(gone ? { missing: true } : {}) };
}

const checkoutFacts = createCheckoutFacts(inspect);

/** Shares work in flight; a later look asks Git again only when the checkout's own files changed. */
export function inspectRepositoryAsync(cwd: string): Promise<RepositoryFacts> {
  const active = pending.get(cwd);
  if (active) return active;
  const next = checkoutFacts(cwd).finally(() => { pending.delete(cwd); });
  pending.set(cwd, next);
  return next;
}

/** A fresh working-tree observation shares the bounded, nonblocking Git command pool. */
export async function inspectWorkingTreeAsync(cwd: string): Promise<boolean | undefined> {
  const output = await readRepositoryGit(cwd, ['status', '--porcelain=v1', '--untracked-files=normal', '-z'],
    { timeoutMs: 5_000, maxBuffer: 4 * 1024 * 1024 });
  return output === undefined ? undefined : output.length > 0;
}
