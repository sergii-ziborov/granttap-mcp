import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SharedSkill } from "../../../../../packages/protocol/schema";
import { projectSharedSkills, readSkillFile } from "../skills";

/** A snapshot carries at most 64 Skills; the repository's own always come first. */
const SNAPSHOT_SKILLS = 64;
/** Rereading a few dozen SKILL.md headers on every snapshot is waste; installs are rare. */
const CACHE_MS = 5 * 60_000;
let cached: { home: string; at: number; skills: SharedSkill[] } | undefined;

/**
 * The Skills a Mesh shows: the repository's own, then those this computer gives every project. A Mesh listed only
 * Skills inside the repository, so a Mac with dozens of claude.ai, plugin and home Skills read as having none
 * (1 December 2026). Names the repository already has keep the repository's row.
 */
export function meshSkills(paths: Array<string | undefined>, endpointId?: string): SharedSkill[] {
  const project = projectSharedSkills(paths, endpointId);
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
export function readComputerSkills(home: string): SharedSkill[] {
  const rows = new Map<string, SharedSkill>();
  const add = (skill: SharedSkill) => { if (!rows.has(skill.name)) rows.set(skill.name, skill); };
  const synced = join(home, ".claude", "skills", "synced");
  for (const account of visible(synced)) {
    for (const skill of skillsIn(join(synced, account))) add({ ...skill, source: "claude.ai Skills · every project" });
  }
  for (const [root, source] of [
    [join(home, ".claude", "skills"), "Claude Code · every project"],
    [join(home, ".agents", "skills"), "Agent Skills (~/.agents) · every project"],
    [join(home, ".codex", "skills"), "Codex · every project"],
    [join(home, ".cursor", "skills"), "Cursor · every project"],
    [join(home, ".cursor", "skills-cursor"), "Cursor · every project"],
  ] as const) {
    for (const skill of skillsIn(root)) add({ ...skill, source });
  }
  for (const plugin of enabledPlugins(home)) add(plugin);
  return [...rows.values()].sort((left, right) => left.name.localeCompare(right.name)).slice(0, SNAPSHOT_SKILLS);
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

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

/** Claude Code's installed user plugins that settings do not turn off, each with the Skills it brings. */
function enabledPlugins(home: string): SharedSkill[] {
  const installed = readJson(join(home, ".claude", "plugins", "installed_plugins.json"))?.plugins;
  if (!installed || typeof installed !== "object") return [];
  const enabled = readJson(join(home, ".claude", "settings.json"))?.enabledPlugins as Record<string, unknown> | undefined;
  const rows: SharedSkill[] = [];
  for (const [key, entries] of Object.entries(installed as Record<string, unknown>)) {
    if (enabled && enabled[key] === false) continue;
    const entry = (Array.isArray(entries) ? entries : []).find(item => item && typeof item === "object"
      && (item as { scope?: unknown }).scope === "user") as { installPath?: unknown; version?: unknown } | undefined;
    if (!entry || typeof entry.installPath !== "string") continue;
    const names = skillsIn(join(entry.installPath, "skills")).map(skill => skill.name).sort();
    if (names.length === 0) continue;
    const plugin = key.split("@")[0]!.slice(0, 120);
    const list = names.join(", ");
    rows.push({
      name: `${plugin} (plugin)`,
      description: `${names.length === 1 ? "1 Skill" : `${names.length} Skills`}: ${list.length > 480 ? `${list.slice(0, 479)}…` : list}`,
      version: typeof entry.version === "string" && entry.version.trim() ? entry.version.trim().slice(0, 64) : undefined,
      source: "Claude Code plugin · every project",
      state: "installed",
    });
  }
  return rows;
}
