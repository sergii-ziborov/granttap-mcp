import { loadRuntimeConfig } from "../../config";
import { inspectRepository } from "../../mesh/catalog";
import { computerId } from "../../mesh/identity/computer";
import { localMeshStore } from "../../mesh/local-remote/local";
import { loadRestrictions, readRepoRestrictions } from "../../mesh/restrictions";
import { projectPolicyFeatureEnabled } from "../../policy/effective-action";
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
  if (readRepoRestrictions(repository.root, project ?? "local")?.rules.length
      || project && (loadRestrictions(project)?.rules.length || governedRevision(project) || projectPolicyFeatureEnabled())) {
    return "This workspace needs GrantTap Project rules that headless Google Antigravity cannot enforce.";
  }
}
