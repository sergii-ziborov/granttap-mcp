import { antigravityCatalogStatus } from "../../providers/antigravity";
import { agentAccountsCatalogStatus } from '../../agent-accounts';
import { computerDisplayName } from "../../../../../packages/core/computer-name";
import type { SessionInfo, SessionsStatus } from "../../../../../packages/protocol/schema";
import { approvalCatalogStatus, loadRuntimeConfig } from "../../config";
import { mcpServersForSession, workspaceSkills, refreshCodexMcpDescriptors } from "../../capabilities";
import { skillsOff } from "../../capabilities/skill-manage/ledger";
import { prepareMonitorSessionInspection, type CatalogInspection } from "../../mesh/catalog";
import { inspectAgentIntegrations } from "../../install";
import { withCloudRunners } from "../../cloud-runners";
import { computerId } from "../../mesh/identity/computer";
import { localMeshStore } from "../../mesh/local-remote/local";
import { meshCatalog } from "../../mesh/runtime";
import { scanSessionHistoryCooperatively, scanSessionsCooperatively, TOKEN_WINDOW_HOURS } from "../../sessions";
import { boundedCatalogHistory } from "../handlers/catalog";
import { sweepAttachments } from "../handlers/receipts";

function decorateSessions(
  sessions: SessionsStatus["sessions"],
  subscriptions: Set<string>,
  inspection?: CatalogInspection,
): SessionsStatus["sessions"] {
  const runtime = loadRuntimeConfig();
  const visible = sessions.filter((session) =>
    runtime.providerSettings[session.agent as keyof typeof runtime.providerSettings] !== false
  );
  const coordinated = runtime.meshEnabled ? meshCatalog(visible, inspection) : visible;
  const off = new Set(skillsOff().map(row => row.name));
  return coordinated.map((session) => {
    const base: SessionInfo = {
      ...session,
      accessLevel: runtime.sessionAccess[session.sessionId] ?? session.accessLevel,
      mcpServers: mcpServersForSession(
        session,
        runtime.sessionMcpDisabled[session.sessionId] ?? [],
      ),
      shellAllowed: !runtime.sessionShellDisabled.includes(session.sessionId),
      ...(runtime.pausedSessions.includes(session.sessionId) ? { paused: true } : {}),
    };
    return subscriptions.has(session.sessionId)
      ? {
          ...base,
          skills: workspaceSkills(session.cwd).map((skill) => ({
            ...skill,
            allowed: ![...off, ...(runtime.sessionSkillsDisabled[session.sessionId] ?? [])].includes(skill.name),
          })),
        }
      : base;
  });
}

export async function monitorSnapshot(input: {
  includeHistory: boolean;
  forceHistory: boolean;
  subscriptions: Set<string>;
  history: (force?: boolean) => Promise<SessionsStatus["sessions"]>;
}): Promise<SessionsStatus> {
  const { includeHistory, forceHistory, subscriptions, history } = input;
  sweepAttachments();
  if (loadRuntimeConfig().meshEnabled) localMeshStore().flush();
  const { sessions, tokensRecent } = await scanSessionsCooperatively();
  const runtime = loadRuntimeConfig();
  const historical = includeHistory ? boundedCatalogHistory(await history(forceHistory), subscriptions) : undefined;
  const all = [...sessions, ...(historical ?? [])].filter(session =>
    runtime.providerSettings[session.agent as keyof typeof runtime.providerSettings] !== false);
  if (all.some(session => session.agent === 'codex')) await refreshCodexMcpDescriptors();
  const inspection = runtime.meshEnabled ? await prepareMonitorSessionInspection(all, forceHistory,
    localMeshStore().endpointBindings(computerId()).flatMap(binding => binding.localPathHint ?? [])) : undefined;
  return {
    type: "sessions.status",
    machine: computerDisplayName(),
    sessions: decorateSessions(sessions, subscriptions, inspection),
    // A finished chat's ring needs only its totals; the breakdown would grow every catalog.
    history: historical ? decorateSessions(historical.map(({ contextUsage: _detail, ...session }) => session),
      subscriptions, inspection) : undefined,
    tokensRecent,
    tokenWindowHours: TOKEN_WINDOW_HOURS,
    tokensAllTime: tokensRecent,
    ...approvalCatalogStatus(runtime),
    ...antigravityCatalogStatus(runtime.providerSettings),
    meshEnabled: runtime.meshEnabled,
    contextCompilerEnabled: runtime.contextCompilerEnabled,
    agents: withCloudRunners(inspectAgentIntegrations()),
    ...agentAccountsCatalogStatus(),
    generatedAt: Date.now(),
  };
}

export function catalogHistory() {
  let historyCache: { generatedAt: number; sessions: SessionsStatus["sessions"] } | undefined;
  let historyRead: Promise<SessionsStatus["sessions"]> | undefined;
  return (force = false): Promise<SessionsStatus["sessions"]> => {
    if (historyRead) return historyRead;
    if (!force && historyCache && Date.now() - historyCache.generatedAt <= 60_000) {
      return Promise.resolve(historyCache.sessions);
    }
    historyRead = scanSessionHistoryCooperatively().then(sessions => {
      historyCache = { generatedAt: Date.now(), sessions };
      return sessions;
    }).finally(() => { historyRead = undefined; });
    return historyRead;
  };
}
