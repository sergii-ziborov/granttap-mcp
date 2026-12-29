import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "../../config/runtime/paths";

/** A Skill the person turned off: where its folders wait, and what was set in Claude Code for it. */
export type SkillOff = {
  name: string;
  source: string;
  description?: string;
  version?: string;
  at: number;
  /** Personal folders moved out of the agents' reach, by the place each came from. */
  folders: { from: string; to: string }[];
  /** Claude Code's own `skillOverrides` value before this one; null when it had none, absent when not touched. */
  override?: string | null;
  /** The Claude Code plugin that was disabled instead. */
  plugin?: string;
};

/** Where turned-off and removed Skills wait: out of every agent's folders, so none of them reads one. */
export function skillStore(dir = configDir()): string { return join(dir, "skills"); }

export function skillsOff(dir = configDir()): SkillOff[] {
  try {
    const rows = (JSON.parse(readFileSync(join(skillStore(dir), "off.json"), "utf8")) as { off?: unknown }).off;
    return Array.isArray(rows) ? rows.filter((row): row is SkillOff => !!row && typeof row === "object"
      && typeof (row as SkillOff).name === "string" && typeof (row as SkillOff).source === "string"
      && Array.isArray((row as SkillOff).folders)) : [];
  } catch { return []; }
}

export function writeSkillsOff(rows: SkillOff[], dir = configDir()): void {
  mkdirSync(skillStore(dir), { recursive: true, mode: 0o700 });
  replaceFile(join(skillStore(dir), "off.json"), `${JSON.stringify({ off: rows }, null, 2)}\n`, 0o600);
}

export function isSkillOff(name: string, dir = configDir()): boolean {
  return skillsOff(dir).some(row => row.name === name);
}

/** Replaces a file whole, so no agent reads half of it. */
export function replaceFile(path: string, body: string, mode?: number): void {
  const temporary = `${path}.granttap-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(temporary, body, mode === undefined ? {} : { mode });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}
