import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { personalSkillRoots } from "../computer-skills/roots";
import { readSkillFile } from "../skills";
import { replaceFile } from "./ledger";

/** Every personal folder that holds a Skill of this name; the copies agents keep apart count each. */
export function personalFolders(home: string, name: string): string[] {
  const found: string[] = [];
  for (const { root } of personalSkillRoots(home)) {
    let entries: string[];
    try { entries = readdirSync(root).filter(entry => !entry.startsWith(".") && entry !== "synced"); } catch { continue; }
    for (const entry of entries) {
      const folder = join(root, entry);
      if (readSkillFile(join(folder, "SKILL.md"))?.name === name) found.push(folder);
    }
  }
  return found;
}

/** Moves a folder, or only the link when it is one; a copy and removal where the disk differs. */
export function moveFolder(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  try { renameSync(from, to); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    cpSync(from, to, { recursive: true, errorOnExist: true, force: false, dereference: false, verbatimSymlinks: true });
    rmSync(from, { recursive: true, force: true });
  }
}

/** A place of its own for a folder taken away; its name says when and which Skill it was. */
export function shelfPlace(store: string, kind: "off" | "removed", folder: string, now: number): string {
  const day = new Date(now).toISOString().slice(0, 10);
  return join(store, kind, `${day}-${randomUUID().slice(0, 8)}`, basename(folder));
}

/** Moves several folders, or none: what was already moved goes back when one refuses. */
export function moveAll(moves: { from: string; to: string }[]): void {
  const done: { from: string; to: string }[] = [];
  try {
    for (const move of moves) { moveFolder(move.from, move.to); done.push(move); }
  } catch (error) {
    for (const move of done.reverse()) { try { moveFolder(move.to, move.from); } catch { /* It waits where it was put. */ } }
    throw error;
  }
}

/** Whether anything, a broken link too, already stands at that path. */
export function occupied(path: string): boolean {
  try { lstatSync(path); return true; } catch { return existsSync(path); }
}

export const textDigest = (text: string) => createHash("sha256").update(text).digest("hex");
export const skillText = (folder: string) => readFileSync(join(folder, "SKILL.md"), "utf8");

/** Replaces the SKILL.md itself, never the link that may lead to it. */
export function writeSkillText(folder: string, text: string): void {
  const path = realpathSync(join(folder, "SKILL.md"));
  replaceFile(path, text, statSync(path).mode & 0o777);
}
