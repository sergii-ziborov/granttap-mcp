import { execFileSync } from "node:child_process";
import { canonicalRepositoryIdentity, sanitizedRepositoryRemote } from "../../identity";
import { folderGone } from "../folder-presence";

export type RepositoryFacts = {
  root: string;
  canonicalRepositoryId: string;
  baseRemote?: string;
  worktree?: string;
  revision?: string;
  branch?: string;
  /** Git was too slow to answer: a missing remote or root here says nothing about the checkout. */
  unanswered?: true;
  /** The folder is no longer on this computer. */
  missing?: true;
};

/** A command stopped at its time limit, unlike one Git answered with "no". */
export function gitTimedOut(error: unknown): boolean {
  const failure = error as { code?: unknown; killed?: unknown } | undefined;
  return failure?.code === "ETIMEDOUT" || failure?.killed === true;
}

/**
 * Whether this checkout has anything a commit-based handoff would leave behind.
 *
 * `git status` rather than `git diff HEAD`, because an untracked file is work
 * the Task Capsule cannot carry just as surely as a modified tracked one.
 * `undefined` means the probe could not answer, which callers must not read as
 * "clean".
 */
export function hasUncommittedWork(cwd: string): boolean | undefined {
  try {
    const status = execFileSync(
      "git",
      ["-C", cwd, "status", "--porcelain=v1", "--untracked-files=normal", "-z"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000,
        maxBuffer: 4 * 1_024 * 1_024 },
    );
    return status.trim().length > 0;
  } catch {
    return undefined;
  }
}

/** The same reading in the explicit form a Task Capsule publishes. */
export function workingTreeState(cwd: string): "clean" | "dirty" | "unknown" {
  const uncommitted = hasUncommittedWork(cwd);
  if (uncommitted === undefined) return "unknown";
  return uncommitted ? "dirty" : "clean";
}

export function inspectRepository(cwd: string): RepositoryFacts {
  let unanswered = false;
  const git = (path: string, args: string[]): string | undefined => {
    try {
      return execFileSync("git", ["-C", path, ...args], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2_000,
      }).trim() || undefined;
    } catch (error) {
      if (gitTimedOut(error)) unanswered = true;
      return undefined;
    }
  };
  const root = git(cwd, ["rev-parse", "--show-toplevel"]) ?? cwd;
  const rawRemote = git(root, ["remote", "get-url", "origin"]);
  const baseRemote = rawRemote ? sanitizedRepositoryRemote(rawRemote) : undefined;
  const worktree = git(root, ["rev-parse", "--show-toplevel"]);
  const facts = {
    root,
    baseRemote,
    canonicalRepositoryId: canonicalRepositoryIdentity(rawRemote, root),
    worktree,
    revision: git(root, ["rev-parse", "HEAD"]),
    branch: git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
    ...(!worktree && folderGone(cwd) ? { missing: true as const } : {}),
  };
  return unanswered ? { ...facts, unanswered } : facts;
}
