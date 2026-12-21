import { loadRuntimeConfig } from "../config";
import { inspectRepository } from "../mesh/catalog";
import { computerId } from "../mesh/identity/computer";
import { localMeshStore } from "../mesh/local-remote/local";
import { loadRestrictions, readRepoRestrictions } from "../mesh/restrictions";
import { governedRevision } from "../policy/governed-projects";

/**
 * Why a provider that runs without GrantTap hooks (Google Antigravity, Kimi Code) cannot take this turn: a
 * Task access setting or a Project rule it cannot enforce. Nothing when no such rule applies.
 */
export function unenforceableRulesRefusal(cwd: string, sessionId: string | undefined, name: string): string | undefined {
  const config = loadRuntimeConfig();
  if (sessionId && (config.sessionMcpDisabled[sessionId]?.length || config.sessionSkillsDisabled[sessionId]?.length
      || config.sessionShellDisabled.includes(sessionId) || config.sessionAccess[sessionId])) {
    return `This Task has GrantTap access rules that headless ${name} cannot enforce.`;
  }
  const repository = inspectRepository(cwd);
  const project = localMeshStore().projectIdForRepository(repository.canonicalRepositoryId, computerId());
  // Only rules the Project has count. Setup turns the Project rules feature on for every computer, and taking
  // that for rules refused Antigravity in every Mesh Project (2026-12-11). A Project given a policy is
  // remembered as governed whether the policy arrived from the phone or the engine reported it.
  if (readRepoRestrictions(repository.root, project ?? "local")?.rules.length
      || project && (loadRestrictions(project)?.rules.length || governedRevision(project))) {
    return `This workspace needs GrantTap Project rules that headless ${name} cannot enforce.`;
  }
}
