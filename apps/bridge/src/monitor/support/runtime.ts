import { antigravityCatalogStatus } from "../../providers/antigravity";
import { runtimeWorkTracker } from "../../runtime-updates/readiness";
import { deviceManagementWorkActive, providerLogins } from '../../device-management';
import { agentAccountsCatalogStatus } from '../../agent-accounts';
import { refreshCodexHooks } from "../../codex-hook-trust";
import { computerDisplayName } from "../../../../../packages/core/computer-name";
import { RelayClient } from "../../../../../packages/core/relay-client";
import type { Payload, SessionInfo, SessionsStatus } from "../../../../../packages/protocol/schema";
import { approvalCatalogStatus, loadRuntimeConfig } from "../../config";
import { monitorLeadership } from "./leadership";
import { mcpServersForSession, workspaceSkills, refreshCodexMcpDescriptors } from "../../capabilities";
import { skillsOff } from "../../capabilities/skill-manage/ledger";
import { prepareMonitorSessionInspection, type CatalogInspection } from "../../mesh/catalog";
import { inspectAgentIntegrations } from "../../install";
import { withCloudRunners } from "../../cloud-runners";
import { localMeshStore } from "../../mesh/local-remote/local";
import { approvalsStatus } from "../../approvals/state";
import { primeSessionKeys } from "../../host/session-keys";
import { meshCatalog } from "../../mesh/runtime";
import { HEARTBEAT_INTERVAL_MS, publishHeartbeat } from "./heartbeat";
import { confirmPendingController } from "../../pairing/controllers";
import { recordControllerName } from "../../pairing/presence";
import { startPublishLoop } from "./publish-loop";
import { openChatUpdates, OPEN_CHAT_INTERVAL_MS } from "../../session-catalog/open-chat-updates";
import { refreshObservedCatalog } from "../../session-catalog/observed-state";
import { blockingDeliveries } from "../../reply/in-flight";
import { adoptedRunsSettling } from "../../reply/survival/adoption";
import type { UpdateBlocker } from "../../runtime-updates/drain";
import { singleFlightPublisher } from "./single-flight";
import { publishedCatalog, rememberPublishedCatalog, resumePublishedChats,
  publishCatalogHeads, stopCatalogHeads } from "../../session-catalog";
import { publishStartedChildren, settleRunsBeyondWindow } from "../../session-catalog/started-children";
import { createMachineLoadPublisher } from "../../machine-load";
import { startMachineLoadLoop } from "../../machine-load/host/loop";
import { startWorkstationWatch } from "../../workstation";
import { captureStartedRunsNow } from "../../machine-load/host/process-sampler";
import { watchHeadlessRuns } from "../../started-by";
import { scanSessionHistoryCooperatively, scanSessionsCooperatively, TOKEN_WINDOW_HOURS } from "../../sessions";
import { boundedCatalogHistory, INTERVAL_MS, publishSessionEvents } from "../handlers/catalog";
import { sweepAttachments } from "../handlers/receipts";
import { handleMonitorMessage } from "../handlers/inbound";
import { lateAnswersSending, lateRunsSettling } from "../message-delivery/acceptance";
import { decorateTaskOriginCatalog } from '../../task-origins';
import { replayNativeQuestions, startQuestionLoop } from '../open-questions';
import { catalogDue, heartbeatGate, phoneWatch } from '../../phone-watch';
import { startTaskActivities } from '../../task-activities';
import { droppedRequestLog } from '../dropped-requests';
import type { PeerConfig } from '../../../../../packages/core/relay-client';

const HISTORY_INTERVAL_MS = 60_000, resumedHeads = new WeakSet<RelayClient>();
import { observeMeshWork, publishMonitorMeshes, stopMonitorMeshes } from "../mesh-publication";
import { publishMonitorCapabilities, stopMonitorCapabilities } from "../capability-publication";
import { annotateLimitContinuations } from "../../limit-continuation";
import { annotateQueueHolds } from "../../limit-queue-hold";
import { annotateCompactionCatalog } from "../../context-compaction";
import { startCatalogFollowUps } from "../catalog-follow-ups";
import { attachWorkingTrees } from "../../working-tree";
import { stopLiveMap } from "../../live-map"; import { openChats } from "../../computer-check";
import { annotateTaskResponseDelay, publishTaskResponseDelays } from "../../task-response-delay";

export type SessionMonitor = {
  publish: () => Promise<void>;
  isLeader: () => boolean;
  canUpdate: () => boolean;
  /** What a runtime update waits for now; runs a newer monitor can take over are not among it. */
  updateBlockers: () => UpdateBlocker[];
  /** Counts work started outside the relay listener, such as a queued delivery, against `canUpdate`. */
  track: <T>(work: () => Promise<T>) => Promise<T>;
  close: () => void;
};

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

async function monitorSnapshot(input: {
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
  const inspection = runtime.meshEnabled ? await prepareMonitorSessionInspection(all, forceHistory) : undefined;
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

async function publishMonitorTick(input: {
  client: RelayClient;
  leadership: ReturnType<typeof monitorLeadership>;
  subscriptions: Set<string>;
  history: (force?: boolean) => Promise<SessionsStatus["sessions"]>;
  clocks: { lastHistoryPublishedAt: number };
  loadLoop: { updateStatus: (status: SessionsStatus) => void };
  forceHistory: boolean;
  active: () => boolean;
}): Promise<{ lastHistoryPublishedAt: number }> {
  const { client, leadership, history, clocks, loadLoop, forceHistory } = input;
  const subscriptions = new Set([...input.subscriptions, ...openChats(client)]);
  let { lastHistoryPublishedAt } = clocks;
  if (!client.isConnected) return { lastHistoryPublishedAt };
  const away = phoneWatch.away;
  if (!away) await publishHeartbeat(client).catch(() => {});
  if (!input.active() || !leadership.acquire()) return { lastHistoryPublishedAt };
  await client.send(approvalsStatus(), "phone", { ttlMs: INTERVAL_MS * 3, reliable: false });
  const initial = lastHistoryPublishedAt === 0;
  if (initial && !resumedHeads.has(client)) {
    const saved = publishedCatalog(client);
    if (saved) {
      let startupStatus = saved;
      try { startupStatus = { ...saved, ...approvalCatalogStatus() }; }
      catch { /* A temporarily unavailable authority must not hide the read-only catalog. */ }
      await client.send(startupStatus, "phone", { ttlMs: INTERVAL_MS * 24, reliable: false });
    }
    if (!input.active()) return { lastHistoryPublishedAt };
    resumedHeads.add(client);
    void resumePublishedChats(client,
      (session, saved) => publishSessionEvents(client, session.sessionId, saved)).catch(() => {});
  }
  const includeHistory = forceHistory || (!initial && Date.now() - lastHistoryPublishedAt >= HISTORY_INTERVAL_MS);
  const snapshot = await monitorSnapshot({ includeHistory, forceHistory, subscriptions, history });
  if (!input.active()) return { lastHistoryPublishedAt };
  const observed = decorateTaskOriginCatalog(refreshObservedCatalog(snapshot), client.room);
  const sessions = attachWorkingTrees(annotateQueueHolds(annotateLimitContinuations(observed.sessions)));
  const now = Date.now();
  const status = annotateCompactionCatalog({ ...observed, sessions: sessions.map(session => annotateTaskResponseDelay(session, now)) });
  rememberPublishedCatalog(client, status);
  // Forty older chats weigh most of a megabyte: the relay hands its copy to a phone that joins, so they go when they change.
  const told = status.history && client.retainedUnchanged?.(status) ? { ...status, history: undefined } : status;
  await client.send(told, "phone", { ttlMs: INTERVAL_MS * 24, reliable: false });
  void publishTaskResponseDelays(client, status.sessions, now).catch(() => {});
  // Provider review is independent of task visibility; a hung hook RPC must
  // never hold the current catalog behind its discovery timeout.
  void refreshCodexHooks().catch(() => {});
  if (includeHistory || initial) lastHistoryPublishedAt = Date.now();
  loadLoop.updateStatus(status);
  startCatalogFollowUps(status);
  void settleRunsBeyondWindow().catch(() => {});
  // Agents keep their coordination without a phone; what only a phone shows is not built for nobody.
  if (away) {
    if (loadRuntimeConfig().meshEnabled) observeMeshWork(status);
    return { lastHistoryPublishedAt };
  }
  publishCatalogHeads(client, status, subscriptions, publishSessionEvents);
  // Which chats each listed chat started, for chats the phone keeps from before.
  void publishStartedChildren(client, status, Date.now(), INTERVAL_MS * 24).catch(() => {});
  if (loadRuntimeConfig().meshEnabled) publishMonitorMeshes(client, status);
  publishMonitorCapabilities(client, status, () => history(false));
  return { lastHistoryPublishedAt };
}

/**
 * Attach task discovery and phone-to-agent delivery to the same relay client
 * used by MCP tools. This keeps STDIO stdout clean and removes the old need for
 * a separate `granttap-mcp monitor` terminal process.
 */
export function startSessionMonitor(client: RelayClient, options: { primary?: boolean; config?: PeerConfig } = {}): SessionMonitor {
  const subscriptions = new Set<string>();
  const leadership = monitorLeadership(Date.now, undefined, () => client.isConnected, options.primary === true);
  restoreMonitorState(client);
  let historyCache: { generatedAt: number; sessions: SessionsStatus["sessions"] } | undefined;
  let historyRead: Promise<SessionsStatus["sessions"]> | undefined;
  let lastHistoryPublishedAt = 0;
  let closed = false;
  const work = monitorWork();
  const loadLoop = monitorLoadLoop(client, leadership);
  const stopActivities = options.config ? startTaskActivities({config: options.config,
    catalog: () => publishedCatalog(client), isLeader: () => !closed && client.isConnected && leadership.acquire()}) : () => {};

  const history = (force = false): Promise<SessionsStatus["sessions"]> => {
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

  let lastTickAt = 0;
  const publish = singleFlightPublisher(async (forceHistory: boolean): Promise<void> => {
    if (closed) return;
    lastTickAt = Date.now();
    const next = await publishMonitorTick({
      client, leadership, subscriptions, history, loadLoop, forceHistory,
      active: () => !closed,
      clocks: { lastHistoryPublishedAt },
    });
    lastHistoryPublishedAt = next.lastHistoryPublishedAt;
  });

  client.replaceablePaused = () => phoneWatch.away;
  const offReturn = phoneWatch.onReturn(() => {
    void publishHeartbeat(client).catch(() => {});
    void publish().catch(() => {});
  });
  const off = listenToPhones(client, { leadership, subscriptions, publish, work });

  const offConnected = client.onConnected?.(() => publish().catch(() => {}));

  const stopCatalog = startPublishLoop({
    connected: () => client.isConnected,
    intervalMs: INTERVAL_MS,
    immediate: true,
    publish: async () => { if (listDue(client, lastTickAt)) await publish().catch(() => {}); },
  });
  // Liveness rides its own loop. Queueing it behind the single-flight catalog
  // would reintroduce exactly the failure it exists to prevent: a busy computer
  // going quiet long enough for the phone to call it offline and drop chats.
  const beat = heartbeatGate();
  const stopHeartbeat = startPublishLoop({
    connected: () => client.isConnected,
    intervalMs: HEARTBEAT_INTERVAL_MS,
    immediate: true,
    publish: async () => { if (beat()) await publishHeartbeat(client).catch(() => {}); },
  });
  const stopQuestions = startQuestionLoop(client, leadership, subscriptions);
  const stopChats = startPublishLoop({
    connected: () => client.isConnected,
    intervalMs: OPEN_CHAT_INTERVAL_MS,
    publish: openChatUpdates({
      catalog: () => publishedCatalog(client), subscriptions,
      active: () => !closed && client.isConnected && !phoneWatch.away && client.audience?.hasFollowers !== false && leadership.acquire(),
      publish: (id, status) => publishSessionEvents(client, id, status, undefined, {history: true}),
    }),
  });

  return {
    publish: () => publish(false),
    isLeader: () => leadership.acquire(),
    canUpdate: work.idle,
    updateBlockers: () => updateBlockers(work.active()),
    track: work.run,
    close: () => {
      closed = true;
      stopActivities();
      offConnected?.();
      offReturn();
      stopCatalog();
      stopCatalogHeads(client);
      stopLiveMap(client);
      stopMonitorCapabilities(client);
      stopMonitorMeshes(client);
      stopHeartbeat();
      stopQuestions();
      stopChats();
      loadLoop.stop();
      off();
      subscriptions.clear();
      leadership.release();
    },
  };
}

function listDue(client: RelayClient, lastAt: number): boolean {
  const working = publishedCatalog(client)?.sessions.some((session) => session.state !== "idle") === true;
  return catalogDue({ away: phoneWatch.away, working, lastAt, now: Date.now() });
}

/** Phone payloads go to the monitor's router; a request it drops is said in one line (`dropped-requests`). */
function listenToPhones(client: RelayClient, input: { leadership: ReturnType<typeof monitorLeadership>;
  subscriptions: Set<string>; publish: (forceHistory?: boolean) => Promise<void>; work: ReturnType<typeof monitorWork> }) {
  const { leadership, subscriptions, publish, work } = input;
  const dropped = droppedRequestLog();
  // Every MCP server hears the phone too; only the one that routes says what it could not take.
  const offUnreadable = client.onUnreadable?.((frame) => { if (leadership.acquire()) dropped.unreadable(frame); });
  const off = client.onMessage((payload: Payload, peerPublicKey) => work.run(async () => {
    if (peerPublicKey) phoneWatch.heard(peerPublicKey, payload.type === "computer.check" || payload.type === "chats.read");
    if (payload.type === "hello" && payload.role === "phone") {
      confirmPendingController(client.room, peerPublicKey);
      recordControllerName(peerPublicKey, payload.deviceName);
      if (leadership.acquire()) {
        await client.send(approvalsStatus(), 'phone', { peerPublicKey, reliable: false, ttlMs: 90_000 })
          .catch(() => {});
        await replayNativeQuestions(client, peerPublicKey);
      }
    }
    try {
      return await handleMonitorMessage(client, payload, { leadership, subscriptions, publish, peerPublicKey });
    } catch (error) {
      if (leadership.acquire()) dropped.unanswered(payload.type, error);
      return false;
    }
  }));
  return () => { offUnreadable?.(); off(); };
}

/** Work a runtime update waits for. A run a newer monitor can take over is not among it (`reply/survival`). */
function monitorWork() {
  return runtimeWorkTracker(() => blockingDeliveries().length > 0 || lateRunsSettling() || adoptedRunsSettling()
    || approvalsStatus().pending.length > 0 || providerLogins.active() || deviceManagementWorkActive());
}

const NEW_TASK = /^__new_([a-z]+)_task__/;

function updateBlockers(commands: number): UpdateBlocker[] {
  const pending = approvalsStatus().pending.length;
  return [
    ...blockingDeliveries().map(({ key, since }): UpdateBlocker => {
      const agent = NEW_TASK.exec(key)?.[1];
      return agent ? { kind: "run", newTask: agent, since } : { kind: "run", sessionId: key.slice(0, 256), since };
    }),
    ...(lateAnswersSending() || adoptedRunsSettling() ? [{ kind: "answer" as const }] : []),
    ...(pending ? [{ kind: "approval" as const, count: pending }] : []),
    ...(providerLogins.active() ? [{ kind: "sign-in" as const }] : []),
    ...(deviceManagementWorkActive() ? [{ kind: "maintenance" as const }] : []),
    ...(commands ? [{ kind: "command" as const, count: commands }] : []),
  ];
}

function restoreMonitorState(client: RelayClient): void {
  primeSessionKeys(client);
  publishedCatalog(client);
}

function monitorLoadLoop(client: RelayClient, leadership: ReturnType<typeof monitorLeadership>) {
  const publishMachineLoad = createMachineLoadPublisher({
    log: (line) => process.stderr.write(`[monitor] ${line}\n`),
  });
  // A headless run that lives seconds is looked at when its transcript appears, by the leader alone.
  const runWatch = watchHeadlessRuns(captureStartedRunsNow);
  const loop = startMachineLoadLoop({
    connected: () => client.isConnected,
    // Only the leader reports load. Every MCP server used to run this loop
    // too, each with the code of the day it started, and the phone flickered
    // between their answers.
    publish: (status, intervalMs) => {
      if (!leadership.acquire()) { runWatch.stop(); return Promise.resolve(undefined); }
      runWatch.start();
      if (phoneWatch.away) return Promise.resolve(undefined);
      return publishMachineLoad(client, status, intervalMs);
    },
    onError: (error) => {
      process.stderr.write(
        `[monitor] load report failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    },
  });
  const stopWorkstation = startWorkstationWatch({
    phone: () => client.isConnected ? client : undefined,
    leader: () => leadership.acquire(),
  });
  return { ...loop, stop: () => { runWatch.stop(); loop.stop(); stopWorkstation(); } };
}
