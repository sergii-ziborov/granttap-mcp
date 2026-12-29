import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { RelayClient } from "../../../../../packages/core/relay-client";
import type { SkillShare, SkillShareResult } from "../../../../../packages/protocol/schema";
import { loadConfig, machineConfigPath } from "../../config";
import { observedComputerId } from "../../mesh/identity/computer";
import { localMeshStore } from "../../mesh/local-remote/local";
import { forgetComputerSkills } from "../computer-skills";
import { skillBundleDigest } from "../skill-bundle";
import { projectSkillDefinitionPath } from "../skills";

export type SkillShareOutcome = { ok: true; name: string } | { ok: false; name: string; reason: string };

/** Where a Skill every project on this computer can use is kept: Claude Code's folder and the shared agents one. */
const targets = (home: string, folder: string) =>
  [join(home, ".claude", "skills", folder), join(home, ".agents", "skills", folder)];

/** Copies a folder through a temporary name, so an agent never reads half a Skill. */
function place(source: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.granttap-${randomUUID()}`;
  try {
    cpSync(source, temporary, { recursive: true, errorOnExist: true, force: false, dereference: false });
    renameSync(temporary, target);
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

/**
 * The repository's own SKILL.md folder, copied into this computer's Skills for every project. A folder already
 * there with the same content counts as shared; a different Skill of that name is left alone.
 */
export function shareProjectSkill(name: string, workspaces: Array<string | undefined>, home = homedir()): SkillShareOutcome {
  const definition = workspaces.map(cwd => projectSkillDefinitionPath(name, cwd)).find(Boolean);
  if (!definition) return { ok: false, name, reason: "missing" };
  const digest = skillBundleDigest(definition);
  if (!digest) return { ok: false, name, reason: "invalid" };
  const source = dirname(definition);
  const places = targets(home, basename(source));
  for (const target of places) {
    if (existsSync(target) && skillBundleDigest(join(target, "SKILL.md")) !== digest) return { ok: false, name, reason: "exists" };
  }
  try {
    for (const target of places) if (!existsSync(target)) place(source, target);
  } catch { return { ok: false, name, reason: "unavailable" }; }
  return { ok: true, name };
}

const CYRILLIC: Record<string, string> = { а: "a", б: "b", в: "v", г: "g", ґ: "g", д: "d", е: "e", ё: "e", є: "ye", ж: "zh",
  з: "z", и: "i", і: "i", ї: "yi", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u",
  ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya" };

/** A folder name agents accept: lowercase Latin words joined by hyphens; Cyrillic is spelled out. */
export function skillFolderName(name: string): string | undefined {
  const latin = [...name.toLowerCase()].map(letter => CYRILLIC[letter] ?? letter).join("");
  const slug = latin.normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  return /^[a-z0-9][a-z0-9-]*$/.test(slug) ? slug.replace(/-+$/, "") : undefined;
}

/** A new SKILL.md written by the person on the phone, for every project on this computer. */
export function createComputerSkill(name: string, description: string, instructions: string,
  home = homedir()): SkillShareOutcome {
  const folder = skillFolderName(name);
  if (!folder) return { ok: false, name, reason: "invalid" };
  const places = targets(home, folder);
  if (places.some(existsSync)) return { ok: false, name: folder, reason: "exists" };
  const line = description.replace(/\s+/g, " ").trim().replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const body = `---\nname: ${folder}\ndescription: "${line}"\n---\n\n${instructions.trim()}\n`;
  const staging = join(home, ".claude", "skills", `.granttap-new-${randomUUID()}`);
  try {
    mkdirSync(staging, { recursive: true, mode: 0o755 });
    writeFileSync(join(staging, "SKILL.md"), body, { mode: 0o644 });
    for (const target of places) place(staging, target);
  } catch { return { ok: false, name: folder, reason: "unavailable" }; } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return { ok: true, name: folder };
}

/** The folders of a Mesh's repository on this computer, as its snapshot names them. */
function localWorkspaces(projectId: string, endpointId: string): Array<string | undefined> {
  const snapshot = localMeshStore().snapshot(projectId, endpointId);
  if (!snapshot) return [];
  const bindings = (snapshot.bindings ?? []).filter(binding => binding.endpointId === endpointId);
  return [bindings.some(binding => binding.localPathHint === snapshot.project.repositoryRoot)
    ? snapshot.project.repositoryRoot : undefined, ...bindings.map(binding => binding.localPathHint)];
}

/** Whether this key is one of the computer's own paired phones; a Mesh member's device is not. */
export function isOwnPhone(client: RelayClient, peerPublicKey: string | undefined): boolean {
  if (!peerPublicKey) return false;
  const machine = loadConfig(machineConfigPath());
  return machine.role === "machine" && machine.room === client.room
    && (machine.peerPublicKey === peerPublicKey || machine.extraPeerPublicKeys?.includes(peerPublicKey) === true);
}

/** `skill.share` from one of this computer's own paired phones; a Mesh member's device is not asked. */
export async function handleSkillShare(client: RelayClient, request: SkillShare, peerPublicKey: string | undefined,
  publish: () => Promise<void>): Promise<boolean> {
  try {
    if (!peerPublicKey || !isOwnPhone(client, peerPublicKey)) return false;
    const endpointId = observedComputerId();
    if (request.endpointId !== endpointId) return false;
    const outcome = request.action === "share"
      ? shareProjectSkill(request.name, localWorkspaces(request.projectId!, endpointId))
      : createComputerSkill(request.name, request.description!, request.instructions!);
    if (outcome.ok) {
      forgetComputerSkills();
      process.stderr.write(`[skills] ${request.action === "share" ? "shared" : "created"} ${outcome.name} for every project\n`);
    }
    const result: SkillShareResult = { type: "skill.share.result", requestId: request.requestId, endpointId,
      ok: outcome.ok, name: outcome.name, ...(outcome.ok ? {} : { reason: outcome.reason }), checkedAt: Date.now() };
    await client.sendToPeer(result, peerPublicKey);
    if (outcome.ok) void publish().catch(() => {});
    return true;
  } catch { return false; }
}
