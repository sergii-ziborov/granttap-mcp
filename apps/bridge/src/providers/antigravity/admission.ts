import { loadRuntimeConfig } from "../../config";
import { inspectRepository } from "../../mesh/catalog";
import { computerId } from "../../mesh/identity/computer";
import { localMeshStore } from "../../mesh/local-remote/local";
import { loadRestrictions, readRepoRestrictions } from "../../mesh/restrictions";
import { governedRevision } from "../../policy/governed-projects";

export function antigravityRefusal(cwd: string, sessionId?: string): string | undefined {
  const config = loadRuntimeConfig();
  if (config.providerSettings.antigravity === false) return "Google Antigravity is disabled in GrantTap Settings.";
  if (sessionId && (config.sessionMcpDisabled[sessionId]?.length || config.sessionSkillsDisabled[sessionId]?.length
      || config.sessionShellDisabled.includes(sessionId) || config.sessionAccess[sessionId])) {
    return "This Task has GrantTap access rules that headless Google Antigravity cannot enforce.";
  }
  const repository = inspectRepository(cwd);
  const project = localMeshStore().projectIdForRepository(repository.canonicalRepositoryId, computerId());
  // Only rules the Project has count. Setup turns the Project rules feature on for every computer, and taking
  // that for rules refused Antigravity in every Mesh Project (2026-12-11). A Project given a policy is
  // remembered as governed whether the policy arrived from the phone or the engine reported it.
  if (readRepoRestrictions(repository.root, project ?? "local")?.rules.length
      || project && (loadRestrictions(project)?.rules.length || governedRevision(project))) {
    return "This workspace needs GrantTap Project rules that headless Google Antigravity cannot enforce.";
  }
}
