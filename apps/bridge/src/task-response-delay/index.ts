import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RelayClient } from "../../../../packages/core/relay-client";
import type { AgentEvent, SessionInfo } from "../../../../packages/protocol/schema";
import { configDir, writePrivateFile } from "../config";
import { sendSessionPayload } from "../host/session-keys";

const DELAY_MS = 30 * 60_000;
const NOTICE_TTL_MS = 24 * 60 * 60_000;
const MAX_NOTICES = 512;
const MAX_NOTICES_PER_SCAN = 6;
const publishingNotices = new Set<string>();

/** Use a pending native turn even when its transcript has become too quiet to count as Working. */
export function annotateTaskResponseDelay(session: SessionInfo, now: number): SessionInfo {
  const { responseDelay: previous, ...current } = session;
  if (session.paused || session.stopped || session.queueHold || session.usageLimit
    || session.backgroundTasks || session.state === "waiting" || session.startedBy) {
    return previous ? current : session;
  }
  const since = session.activeTurnStartedAt
    ?? (session.state === "working" ? session.lastMessageAt : undefined);
  if (!since || since > now - DELAY_MS) return previous ? current : session;
  const progressAt = Math.max(since, session.lastActivityAt);
  return { ...current, responseDelay: { since, restartSuggested: progressAt <= now - DELAY_MS } };
}

type NoticeOptions = {
  root?: string;
  send?: typeof sendSessionPayload;
};

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function loadNotices(path: string, now: number, active: Set<string>): Map<string, number> {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(raw)) return new Map();
    return new Map(raw.flatMap((entry): [string, number][] => {
      if (!Array.isArray(entry)) return [];
      const [key, at] = entry;
      return typeof key === "string" && typeof at === "number" && (active.has(key) || at > now - NOTICE_TTL_MS)
        ? [[key, at]] : [];
    }).slice(-MAX_NOTICES));
  } catch { return new Map(); }
}

/** One notice per unanswered turn and escalation, retained across monitor reconnects and restarts. */
export async function publishTaskResponseDelays(
  client: RelayClient, sessions: SessionInfo[], now: number, options: NoticeOptions = {},
): Promise<void> {
  const notices = sessions.filter((session) => session.responseDelay);
  if (!notices.length) return;
  const path = join(options.root ?? configDir(), "task-response-delay", digest(client.room) + ".json");
  if (publishingNotices.has(path)) return;
  publishingNotices.add(path);
  try { await publishNotices(client, notices, now, path, options); }
  finally { publishingNotices.delete(path); }
}

function noticeKey(session: SessionInfo, restartSuggested = session.responseDelay!.restartSuggested): string {
  return digest(JSON.stringify([session.agent, session.sessionId, session.responseDelay!.since, restartSuggested]));
}

async function publishNotices(
  client: RelayClient, notices: SessionInfo[], now: number, path: string, options: NoticeOptions,
): Promise<void> {
  const active = new Set(notices.flatMap(session => [noticeKey(session, false), noticeKey(session, true)]));
  const published = loadNotices(path, now, active);
  const send = options.send ?? sendSessionPayload;
  let sent = 0;
  for (const session of notices) {
    const { since, restartSuggested } = session.responseDelay!;
    const key = noticeKey(session);
    if (published.has(key)) continue;
    const notice: AgentEvent = {
      type: "agent.event", kind: "status", sessionId: session.sessionId,
      projectId: session.projectId, taskId: session.taskId, computerId: session.computerId,
      createdAt: since + DELAY_MS,
      text: restartSuggested
        ? "No answer or recorded activity for 30 minutes. Open this chat to check the agent and consider restarting it."
        : "No final answer for 30 minutes. This chat recorded activity within the last 30 minutes.",
    };
    try {
      await send(client, notice, session.sessionId, "phone",
        { ttlMs: NOTICE_TTL_MS, wake: true, deliveryId: `response-delay-${key}` });
    } catch { continue; }
    published.set(key, now);
    if (++sent >= MAX_NOTICES_PER_SCAN) break;
  }
  if (sent) writePrivateFile(path, JSON.stringify([...published].slice(-MAX_NOTICES)));
}
