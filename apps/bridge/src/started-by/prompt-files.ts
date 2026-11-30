import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { lineageText } from "./headless";

/** A request file is a short text a script reads; anything larger or not a regular file is not one. */
const MAX_BYTES = 256 * 1024;
const MAX_FILES = 8;
/** Absolute paths a command names: `/tmp/prompt.txt`, `~/work/ask.md`, `$HOME/ask.md`. */
const PATHS = /(?:^|[\s=,:([{])((?:\/|~\/|\$HOME\/)[^\s)'",;\]}]+)/g;
const read = new Map<string, { mtimeMs: number; size: number; text: string }>();

function fileText(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_BYTES) return undefined;
    const known = read.get(path);
    if (known && known.mtimeMs === stat.mtimeMs && known.size === stat.size) return known.text;
    const buffer = Buffer.alloc(stat.size);
    const text = lineageText(buffer.subarray(0, readSync(fd, buffer, 0, stat.size, 0)).toString("utf8"));
    read.delete(path);
    read.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, text });
    while (read.size > 64) read.delete(read.keys().next().value!);
    return text;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Whether a file the command names holds the request: a script that reads its prompt from a file
 * (`prompt = open("/tmp/ask.txt").read()`) leaves no request in the command itself. On 30 November 2026
 * three chats a chat started that way stood apart from it. Only small regular files are read, on this
 * computer, and only to compare; nothing read is kept beyond this check or published.
 */
export function requestInNamedFile(command: string, lead: string): boolean {
  const home = homedir();
  const paths = [...new Set([...command.matchAll(PATHS)].map((match) => match[1]!.replace(/^~\//, `${home}/`)
    .replace(/^\$HOME\//, `${home}/`)))].slice(0, MAX_FILES);
  return paths.some((path) => fileText(path)?.includes(lead) === true);
}
