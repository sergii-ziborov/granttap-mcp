import { spawnSync } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sensitivePath } from "../../sessions/support/edit-stats";
import { repositoryRootOf } from "../../sessions/support/repository-checkout";
import { redactSecrets } from "../../sessions/telemetry/command-preview";
import type { RecordedFileChange } from "../changes";

export type RecordedCommit = { cwd: string; revision: string };
export const MAX_RECORDED_COMMITS = 12;
const MAX_COMMIT_FILES = 64;
const MAX_DIFF_PREVIEW = 2048;

// The direct shell and the agent's shell launch both record argv. Only match a
// Git commit in the recorded cwd, optionally chained with other Git commands.
function runsGitCommit(argv: string[]): boolean {
  if (["git", "/usr/bin/git"].includes(argv[0] ?? "")) {
    let subcommand = 1;
    while (argv[subcommand] === "-c" && /^user\.(name|email)=/.test(argv[subcommand + 1] ?? "")) subcommand += 2;
    return argv[subcommand] === "commit";
  }
  if (argv.length !== 3 || !/^(?:\/bin\/)?(?:zsh|bash|sh)$/.test(argv[0]!) || !/^-(?:l?c)$/.test(argv[1]!)) return false;
  const command = argv[2]!;
  // Consume complete quoted arguments before looking for a shell chain operator.
  const token = /(?:'[^']*'|"[^"`$]*"|[^\s'"&;|\n\r`$<>\\()])+|&&|[^\s]/g;
  const segments: string[][] = [[]];
  for (const part of command.match(token) ?? []) {
    if (part === "&&") segments.push([]);
    else if (/^[&;|`$<>\\()'\"]$/.test(part)) return false;
    else segments.at(-1)!.push(part.replace(/^(['"])(.*)\1$/, "$2"));
  }
  if (/[\n\r]/.test(command)) return false;
  return segments.every((segment) => ["git", "/usr/bin/git"].includes(segment[0] ?? "")
    && (runsGitCommit(segment) || ["add", "diff", "status"].includes(segment[1] ?? "")))
    && segments.filter(runsGitCommit).length === 1;
}

/** A native successful commit, with the revision Git printed for that command. */
export function recordedCommit(item: any): RecordedCommit | undefined {
  if (item?.type !== "CommandExecution" || item.status !== "completed" || item.exit_code !== 0
    || typeof item.cwd !== "string" || typeof item.aggregated_output !== "string"
    || !Array.isArray(item.command) || !item.command.every((arg: unknown) => typeof arg === "string")) return undefined;
  const headers = [...item.aggregated_output.matchAll(/^\[[^\]\r\n]+ ([a-f0-9]{7,64})\](?: |$)/gm)];
  if (headers.length !== 1 || !runsGitCommit(item.command)) return undefined;
  try {
    const cwd = item.cwd.startsWith("file:") ? fileURLToPath(item.cwd) : item.cwd;
    if (isAbsolute(cwd)) return { cwd, revision: headers[0]![1]! };
  } catch { /* Bad or non-local file URL. */ }
  return undefined;
}

function readGit(folder: string, revision: string, preview: boolean) {
  return spawnSync("git", ["--no-pager", "--no-optional-locks", "-C", folder, "diff-tree", "--root",
    "--no-commit-id", "-r", "--no-renames", "--no-relative", "--no-ext-diff", "--no-textconv", "--no-color",
    "--numstat", "-z", ...(preview ? ["--patch"] : []), `${revision}^{commit}`, "--"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1_500, maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  });
}

/** Read the immutable commit with Git, even when its checkout is clean. */
export function committedChanges(commit: RecordedCommit): { files: RecordedFileChange[]; complete: boolean } {
  const folder = repositoryRootOf(commit.cwd);
  if (!folder) return { files: [], complete: false };
  const combined = readGit(folder, commit.revision, true);
  const output = combined.status === 0 ? combined : readGit(folder, commit.revision, false);
  if (output.status !== 0) return { files: [], complete: false };
  // -z keeps filenames (including tabs and newlines) separate from diff text.
  // Git emits both formats from the same ordered list of file pairs.
  const records = output.stdout.split("\0");
  const patch = records.pop() ?? "";
  if (patch && records.at(-1) === "") records.pop();
  const sections = patch.split(/^diff --git /m).slice(1);
  const hasPreviews = sections.length === records.length;
  const files: RecordedFileChange[] = [];
  let complete = true;
  for (const [index, record] of records.entries()) {
    const stat = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(record);
    if (!stat || sensitivePath(stat[3])) continue;
    const path = join(folder, stat[3]!);
    if (path.length > 2048 || files.length === MAX_COMMIT_FILES) { complete = false; continue; }
    const diff = hasPreviews ? redactSecrets(`diff --git ${sections[index]!}`) : "";
    files.push({ path, folder, linesAdded: Number(stat[1]) || 0, linesRemoved: Number(stat[2]) || 0,
      diff: diff.slice(0, MAX_DIFF_PREVIEW),
      ...(!hasPreviews || diff.length > MAX_DIFF_PREVIEW ? { diffTruncated: true } : {}) });
  }
  return { files, complete };
}
