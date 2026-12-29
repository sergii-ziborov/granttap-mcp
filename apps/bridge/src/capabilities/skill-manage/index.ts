import { homedir } from "node:os";
import { join } from "node:path";
import type { RelayClient } from "../../../../../packages/core/relay-client";
import { SKILL_TEXT_MAX, type SkillManage, type SkillManageResult } from "../../../../../packages/protocol/schema";
import { configDir } from "../../config/runtime/paths";
import { observedComputerId } from "../../mesh/identity/computer";
import { forgetComputerSkills, readComputerSkills } from "../computer-skills";
import { claudePluginKey, PLUGIN_ROW } from "../computer-skills/plugins";
import { isOwnPhone } from "../skill-share";
import { readSkillFile } from "../skills";
import { setClaudePlugin, setClaudeSkill } from "./claude-settings";
import { moveAll, occupied, personalFolders, shelfPlace, skillText, textDigest, writeSkillText } from "./folders";
import { skillsOff, skillStore, writeSkillsOff, type SkillOff } from "./ledger";

export type SkillManageOutcome = { ok: true; text?: string; digest?: string } | { ok: false; reason: string };
type Where = { home: string; dir: string; now: number };
const refused = (reason: string): SkillManageOutcome => ({ ok: false, reason });

/**
 * Turned off, a Skill leaves every agent on this computer: its personal folders are moved away, Claude Code
 * hides one that a repository or claude.ai keeps, and a plugin is disabled whole. The hooks refuse it as well
 * (`isSkillOff`), so a chat that already read about it cannot start it either.
 */
function turnOff(name: string, where: Where): SkillManageOutcome {
  const rows = skillsOff(where.dir);
  if (rows.some(row => row.name === name)) return { ok: true };
  const known = readComputerSkills(where.home, where.dir).find(skill => skill.name === name);
  const row: SkillOff = { name, source: known?.source ?? "project-workspace", at: where.now, folders: [],
    ...(known?.description ? { description: known.description } : {}), ...(known?.version ? { version: known.version } : {}) };
  if (name.endsWith(PLUGIN_ROW)) {
    const key = claudePluginKey(where.home, name);
    if (!key) return refused("missing");
    setClaudePlugin(where.home, key, false);
    writeSkillsOff([...rows, { ...row, plugin: key }], where.dir);
    return { ok: true };
  }
  row.folders = personalFolders(where.home, name)
    .map(from => ({ from, to: shelfPlace(skillStore(where.dir), "off", from, where.now) }));
  // Written first: a move that is cut short still knows where each folder went.
  writeSkillsOff([...rows, row], where.dir);
  try {
    moveAll(row.folders);
    row.override = setClaudeSkill(where.home, name, "off");
    writeSkillsOff([...rows, row], where.dir);
  } catch (error) {
    // Claude Code's settings may refuse a change; the folders and the hooks still keep the Skill off.
    if (row.folders.some(folder => !occupied(folder.to))) { writeSkillsOff(rows, where.dir); throw error; }
  }
  return { ok: true };
}

function turnOn(name: string, where: Where): SkillManageOutcome {
  const rows = skillsOff(where.dir), row = rows.find(item => item.name === name);
  if (!row) return { ok: true };
  if (row.plugin) setClaudePlugin(where.home, row.plugin, true);
  else {
    moveAll(row.folders.filter(folder => occupied(folder.to))
      // Installed again meanwhile: the new copy stays, and the old one is kept aside.
      .map(folder => ({ from: folder.to, to: occupied(folder.from)
        ? shelfPlace(skillStore(where.dir), "removed", folder.from, where.now) : folder.from })));
    if (row.override !== undefined) setClaudeSkill(where.home, name, row.override);
  }
  writeSkillsOff(rows.filter(item => item !== row), where.dir);
  return { ok: true };
}

/** A removed Skill waits in `skills/removed` of GrantTap's folder; nothing is erased from the disk. */
function remove(name: string, where: Where): SkillManageOutcome {
  const rows = skillsOff(where.dir), row = rows.find(item => item.name === name);
  const folders = [...personalFolders(where.home, name), ...(row?.folders ?? []).map(folder => folder.to).filter(occupied)];
  if (folders.length === 0) return refused(kept(name, where));
  moveAll(folders.map(from => ({ from, to: shelfPlace(skillStore(where.dir), "removed", from, where.now) })));
  if (row) {
    if (row.override !== undefined) setClaudeSkill(where.home, name, row.override);
    writeSkillsOff(rows.filter(item => item !== row), where.dir);
  }
  return { ok: true };
}

/** Why a Skill has no personal folder here: something else keeps it, or it is gone. */
function kept(name: string, where: Where): string {
  return name.endsWith(PLUGIN_ROW) || readComputerSkills(where.home, where.dir).some(skill => skill.name === name) ? "managed" : "missing";
}

/** The folders that hold this Skill's text, in use or turned off. */
function holders(name: string, where: Where): string[] {
  const row = skillsOff(where.dir).find(item => item.name === name);
  return [...personalFolders(where.home, name), ...(row?.folders ?? []).map(folder => folder.to)
    .filter(folder => readSkillFile(join(folder, "SKILL.md")))];
}

function read(name: string, where: Where): SkillManageOutcome {
  const folder = holders(name, where)[0];
  if (!folder) return refused(kept(name, where));
  const text = skillText(folder);
  return text.length > SKILL_TEXT_MAX ? refused("large") : { ok: true, text, digest: textDigest(text) };
}

/** Every copy with the text that was read gets the new one; a different copy of the same name is left alone. */
function edit(name: string, text: string, digest: string, where: Where): SkillManageOutcome {
  const folders = holders(name, where);
  if (folders.length === 0) return refused(kept(name, where));
  const same = folders.filter(folder => textDigest(skillText(folder)) === digest);
  if (same.length === 0 || same[0] !== folders[0]) return refused("changed");
  const parsed = readSkillFile(text, true);
  if (parsed?.name !== name || !parsed.description) return refused("invalid");
  for (const folder of same) writeSkillText(folder, text);
  return { ok: true, digest: textDigest(text) };
}

export function manageSkill(request: Pick<SkillManage, "action" | "name" | "text" | "digest">,
  where: Where = { home: homedir(), dir: configDir(), now: Date.now() }): SkillManageOutcome {
  try {
    switch (request.action) {
      case "off": return turnOff(request.name, where);
      case "on": return turnOn(request.name, where);
      case "remove": return remove(request.name, where);
      case "read": return read(request.name, where);
      case "edit": return edit(request.name, request.text!, request.digest!, where);
    }
  } catch { return refused("unavailable"); }
}

/** `skill.manage` from one of this computer's own paired phones. */
export async function handleSkillManage(client: RelayClient, request: SkillManage, peerPublicKey: string | undefined,
  publish: () => Promise<void>): Promise<boolean> {
  try {
    const endpointId = observedComputerId();
    if (!isOwnPhone(client, peerPublicKey) || request.endpointId !== endpointId) return false;
    const outcome = manageSkill(request);
    if (outcome.ok && request.action !== "read") {
      forgetComputerSkills();
      process.stderr.write(`[skills] ${request.action} ${request.name} from the phone\n`);
    }
    const result: SkillManageResult = { type: "skill.manage.result", requestId: request.requestId, endpointId,
      action: request.action, name: request.name, checkedAt: Date.now(), ...outcome };
    await client.sendToPeer(result, peerPublicKey!);
    if (outcome.ok && request.action !== "read") void publish().catch(() => {});
    return true;
  } catch { return false; }
}
