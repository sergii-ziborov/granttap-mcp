import { currentInstanceEpoch } from "../host/instance-epoch";
import { currentConfigRevision } from "./commands";
import { autoAcceptLevelFor, loadRuntimeConfig } from "./runtime";

/** Current effective approval settings and the authority for the next change. */
export function approvalCatalogStatus(runtime = loadRuntimeConfig()) {
  return {
    gatingEnabled: runtime.enabled,
    excludedSessions: runtime.excludedSessions,
    autoAcceptDefault: runtime.autoAcceptDefault,
    autoAcceptBySession: Object.fromEntries(Object.keys(runtime.autoAcceptBySession)
      .map(id => [id, autoAcceptLevelFor(id)])),
    autoAcceptByProject: runtime.autoAcceptByProject,
    autoAcceptPaused: runtime.autoAcceptPaused,
    configRevision: currentConfigRevision(),
    instanceEpoch: currentInstanceEpoch(),
  };
}
