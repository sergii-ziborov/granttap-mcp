import { refreshCodexHooks } from "../../codex-hook-trust";
import { RelayClient } from "../../../../../packages/core/relay-client";
import type { SessionsStatus } from "../../../../../packages/protocol/schema";
import { approvalCatalogStatus, configDir, loadRuntimeConfig } from "../../config";
import { monitorLeadership } from "./leadership";
import { approvalsStatus } from "../../approvals/state";
import { primeSessionKeys } from "../../host/session-keys";
import { HEARTBEAT_INTERVAL_MS, publishHeartbeat } from "./heartbeat";
import { startPublishLoop } from "./publish-loop";
import { openChatUpdates, OPEN_CHAT_INTERVAL_MS } from "../../session-catalog/open-chat-updates";
import { refreshObservedCatalog } from "../../session-catalog/observed-state";
import type { UpdateBlocker } from "../../runtime-updates/drain";
import { singleFlightPublisher } from "./single-flight";
import { publishedCatalog, rememberPublishedCatalog, resumePublishedChats, publishCatalogHeads, stopCatalogHeads } from "../../session-catalog";
import { publishStartedChildren, settleRunsBeyondWindow } from "../../session-catalog/started-children";
import { createMachineLoadPublisher } from "../../machine-load";
import { startMachineLoadLoop } from "../../machine-load/host/loop";
import { startWorkstationWatch } from "../../workstation";
import { captureStartedRunsNow } from "../../machine-load/host/process-sampler";
import { watchHeadlessRuns } from "../../started-by";
import { INTERVAL_MS, publishSessionEvents } from "../handlers/catalog";
import { decorateTaskOriginCatalog } from '../../task-origins';
import { startQuestionLoop } from '../open-questions';
import { catalogDue, heartbeatGate, phoneWatch } from '../../phone-watch';
import { startTaskActivities } from '../../task-activities';
import type { PeerConfig } from '../../../../../packages/core/relay-client';
import { observeMeshWork, publishMonitorMeshes, stopMonitorMeshes } from "../mesh-publication";
import { publishMonitorCapabilities, stopMonitorCapabilities } from "../capability-publication";
import { annotateLimitContinuations } from "../../limit-continuation";
import { annotateQueueHolds } from "../../limit-queue-hold";
import { annotateCompactionCatalog } from "../../context-compaction";
import { startCatalogFollowUps } from "../catalog-follow-ups";
import { attachWorkingTrees } from "../../working-tree";
import { stopLiveMap } from "../../live-map";
import { openChats } from "../../computer-check";
import { annotateTaskResponseDelay, publishTaskResponseDelays } from "../../task-response-delay";
import { watchStorage } from "../relay-link";
import { catalogHistory, monitorSnapshot } from "../catalog-snapshot";
import { listenToPhones, monitorWork, updateBlockers } from "../phone-requests";

const HISTORY_INTERVAL_MS = 60_000, resumedHeads = new WeakSet<RelayClient>();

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
  const history = catalogHistory();
  let lastHistoryPublishedAt = 0;
  let closed = false;
  const work = monitorWork();
  const storage = options.primary ? watchStorage(client, configDir()) : undefined;
  const loadLoop = monitorLoadLoop(client, leadership);
  const stopActivities = options.config ? startTaskActivities({config: options.config,
    catalog: () => publishedCatalog(client), isLeader: () => !closed && client.isConnected && leadership.acquire()}) : () => {};

  let lastTickAt = 0;
  const publish = singleFlightPublisher(async (forceHistory: boolean): Promise<void> => {
    if (closed) return;
    lastTickAt = Date.now();
    const next = await publishMonitorTick({
      client, leadership, subscriptions, history, loadLoop, forceHistory,
      active: () => !closed,
      clocks: { lastHistoryPublishedAt },
    }).catch(error => { storage?.failed(error); throw error; });
    lastHistoryPublishedAt = next.lastHistoryPublishedAt;
  });

  client.replaceablePaused = () => phoneWatch.away;
  const offReturn = phoneWatch.onReturn(() => {
    void publishHeartbeat(client).catch(() => {});
    void publish().catch(() => {});
  });
  const off = listenToPhones(client, { leadership, subscriptions, publish, work, storage });

  const offConnected = client.onConnected?.(() => {
    storage?.connected();
    return publish().catch(() => {});
  });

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
      storage?.close();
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
