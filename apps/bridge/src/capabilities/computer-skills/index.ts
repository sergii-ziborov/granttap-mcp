import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SharedSkill } from "../../../../../packages/protocol/schema";
import { configDir } from "../../config/runtime/paths";
import { skillsOff } from "../skill-manage/ledger";
import { projectSharedSkills, readSkillFile } from "../skills";
import { enabledClaudePlugins, PLUGIN_ROW } from "./plugins";
import { personalSkillRoots } from "./roots";

/** A snapshot carries at most 64 Skills; the repository's own always come first. */
const SNAPSHOT_SKILLS = 64;
/** Rereading a few dozen SKILL.md headers on every snapshot is waste; installs are rare. */
const CACHE_MS = 5 * 60_000;
const PROJECT_SOURCE = "project-workspace";
/**
 * A turned-off Skill says so in its source ("Codex · off · every project"). The snapshot is checked strictly by
 * other computers' older versions, so it cannot carry a new field or state.
 */
const offSource = (source: string) => source.includes(" · ") ? source.replace(" · ", " · off · ") : `${source} · off`;
let cached: { home: string; at: number; skills: SharedSkill[] } | undefined;

/**
 * The Skills a Mesh shows: the repository's own, then those this computer gives every project. A Mesh listed only
 * Skills inside the repository, so a Mac with dozens of claude.ai, plugin and home Skills read as having none
 * (1 December 2026). Names the repository already has keep the repository's row.
 */
export function meshSkills(paths: Array<string | undefined>, endpointId?: string): SharedSkill[] {
  const off = new Set(skillsOff().map(row => row.name));
  const project = projectSharedSkills(paths, endpointId)
    .map(skill => off.has(skill.name) ? { ...skill, source: offSource(skill.source ?? PROJECT_SOURCE) } : skill);
  const names = new Set(project.map(skill => skill.name));
  return [...project, ...computerSkills(endpointId).filter(skill => !names.has(skill.name))].slice(0, SNAPSHOT_SKILLS);
}

/** After a Skill is shared or written here, the next snapshot reads the folders again. */
export function forgetComputerSkills(): void { cached = undefined; }

/** This computer's Skills for every project, read at most every five minutes. */
export function computerSkills(endpointId?: string, home = homedir(), now = Date.now()): SharedSkill[] {
  if (!cached || cached.home !== home || now - cached.at > CACHE_MS) cached = { home, at: now, skills: readComputerSkills(home) };
  return cached.skills.map(skill => endpointId ? { ...skill, endpointId } : { ...skill });
}

/**
 * Personal Skills one row each, where each agent finds them; an enabled Claude Code plugin as one row naming its
 * Skills, since one plugin alone can hold eighty. Hidden folders, such as the staging copies of synced Skills,
 * are not Skills.
 */
export function readComputerSkills(home: string, dir = configDir()): SharedSkill[] {
  const rows = new Map<string, SharedSkill>();
  const add = (skill: SharedSkill) => { if (!rows.has(skill.name)) rows.set(skill.name, skill); };
  const synced = join(home, ".claude", "skills", "synced");
  for (const account of visible(synced)) {
    for (const skill of skillsIn(join(synced, account))) add({ ...skill, source: "claude.ai Skills · every project" });
  }
  for (const { root, source } of personalSkillRoots(home)) {
    for (const skill of skillsIn(root)) add({ ...skill, source });
  }
  for (const plugin of pluginSkills(home)) add(plugin);
  const off = skillsOff(dir).filter(row => row.source !== PROJECT_SOURCE).map((row): SharedSkill => ({ name: row.name,
    description: row.description, version: row.version, source: offSource(row.source), state: "installed" }));
  const hidden = new Set(off.map(row => row.name));
  // Those turned off come first: a computer with more Skills than fit must still show how to bring them back.
  return [...off, ...[...rows.values()].filter(row => !hidden.has(row.name)).sort((left, right) => left.name.localeCompare(right.name))]
    .slice(0, SNAPSHOT_SKILLS);
}

function visible(directory: string): string[] {
  try { return readdirSync(directory).filter(entry => !entry.startsWith(".")).sort(); } catch { return []; }
}

function skillsIn(root: string): SharedSkill[] {
  const skills: SharedSkill[] = [];
  for (const entry of visible(root)) {
    if (entry === "synced") continue;
    try { if (!statSync(join(root, entry)).isDirectory()) continue; } catch { continue; }
    const skill = readSkillFile(join(root, entry, "SKILL.md"));
    if (skill) skills.push({ name: skill.name, description: skill.description, version: skill.version, state: "installed" });
  }
  return skills;
}

/** One row per enabled Claude Code plugin, naming the Skills it brings. */
function pluginSkills(home: string): SharedSkill[] {
  const rows: SharedSkill[] = [];
  for (const plugin of enabledClaudePlugins(home)) {
    const names = skillsIn(join(plugin.installPath, "skills")).map(skill => skill.name).sort();
    if (names.length === 0) continue;
    const list = names.join(", ");
    rows.push({
      name: plugin.name + PLUGIN_ROW,
      description: `${names.length === 1 ? "1 Skill" : `${names.length} Skills`}: ${list.length > 480 ? `${list.slice(0, 479)}…` : list}`,
      version: plugin.version,
      source: "Claude Code plugin · every project",
      state: "installed",
    });
  }
  return rows;
}
