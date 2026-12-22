import { randomUUID } from "node:crypto";
import type { ActivityEntry, SessionInfo } from "../../../../../packages/protocol/schema";
import { childTitle } from "../support/child-threads";
import { recordedConversationHistory } from "./history";
import { appendConversationEntry, conversationRecords, readConversation, sameConversationWorkspace, writeConversation,
  type ConversationRecord, type RecordedProvider } from "./storage";
export { recordedConversationHistory } from "./history";
export { conversationSessions } from "./storage";

type ToolFactory = (prefix: string, write: (entry: ActivityEntry) => void) => { update: (raw: unknown) => void };

/**
 * Preserve the visible part of a provider execution independently of its native conversation store. `account`:
 * the pod account the turn ran in (`../../agent-pods`); the chat names it, and its follow-ups run there again.
 */
export function beginRecordedTurn(provider: RecordedProvider, input: { sessionId: string; cwd: string; text: string;
  session?: SessionInfo; model?: string; attachments?: string[]; account?: { id: string; label: string } },
  buildTools?: ToolFactory) {
  const previous = readConversation(input.sessionId, provider);
  if (previous && !sameConversationWorkspace(previous, input.cwd)) throw new Error("Conversation history belongs to another workspace");
  const now = Date.now(), turn = randomUUID(), base = input.session ?? previous?.session;
  const lastSuccessfulTurnAt = previous?.lastSuccessfulTurnAt ?? (previous && provider !== "cursor"
    ? lastArchivedFinal(provider, previous.session) : undefined);
  const record: ConversationRecord = { version: 1, turn, owner: process.pid, lastSuccessfulTurnAt, session: {
    sessionId: input.sessionId, agent: provider, cwd: input.cwd,
    ...(input.account ? { account: input.account.id, accountLabel: input.account.label } : {}),
    title: base?.title ?? childTitle(input.text)?.slice(0, 120), model: input.model ?? base?.model,
    state: "working", startedAt: base?.startedAt ?? now, lastActivityAt: now, lastMessageAt: now,
    tokensSession: base?.tokensSession ?? 0, tokensLastTurn: base?.tokensLastTurn ?? 0,
    projectId: base?.projectId, taskId: base?.taskId, computerId: base?.computerId,
  } };
  writeConversation(record, provider);
  appendConversationEntry(input.sessionId, { id: `${provider}-turn:${turn}:user`, kind: "user",
    text: input.text.slice(0, 64_000), createdAt: now,
    ...(input.attachments?.length ? { attachments: input.attachments } : {}) }, provider);
  let response = "", timer: NodeJS.Timeout | undefined, finished = false, segment = 0;
  const change = (apply: (current: ConversationRecord) => void) => {
    const current = readConversation(input.sessionId, provider);
    if (!current || current.turn !== turn) return;
    apply(current); current.session.lastActivityAt = Date.now(); writeConversation(current, provider);
  };
  const flush = () => {
    if (timer) clearTimeout(timer); timer = undefined;
    if (!response.trim() || finished) return;
    change(current => { current.live = { id: `${provider}-turn:${turn}:assistant${segment ? ':' + segment : ''}`, kind: "message",
      text: response, createdAt: current.live?.createdAt ?? Date.now() }; });
  };
  const tools = buildTools?.(`${input.sessionId}:${provider}-turn:${turn}`, entry => {
    change(() => appendConversationEntry(input.sessionId, entry, provider));
  });
  return {
    state(state: "working" | "waiting") { if (!finished) change(current => { current.session.state = state; }); },
    update(text: string) {
      if (finished) return; response = text.slice(-64_000);
      if (!timer) { timer = setTimeout(() => {
        try { flush(); } catch { /* The final flush retries without crashing the machine runtime. */ }
      }, 400); timer.unref(); }
    },
    tool(raw: unknown) {
      if (finished) return;
      if (raw && typeof raw === 'object' && (raw as { sessionUpdate?: unknown }).sessionUpdate === 'tool_call') {
        flush();
        change(current => {
          if (current.live) appendConversationEntry(input.sessionId, current.live, provider);
          delete current.live;
        });
        response = ''; segment++;
      }
      tools?.update(raw);
    },
    entry(entry: ActivityEntry) {
      if (!finished) change(() => appendConversationEntry(input.sessionId, entry, provider));
    },
    finish(error?: string, tokens?: number) {
      if (finished) return;
      flush(); finished = true;
      change(current => {
        if (current.live) appendConversationEntry(input.sessionId, { ...current.live, kind: error ? 'message' : 'final' }, provider);
        if (error) appendConversationEntry(input.sessionId, { id: `${provider}-turn:${turn}:status`, kind: "status",
          text: error.slice(0, 4_000), createdAt: Date.now() }, provider);
        if (!error && provider !== "cursor") current.lastSuccessfulTurnAt = Date.now();
        delete current.live; current.session.state = "idle";
        if (tokens != null) {
          current.session.tokensLastTurn = tokens;
          current.session.tokensSession += tokens;
        } else if (provider !== "cursor") current.session.tokensLastTurn = 0;
      });
    },
  };
}

function lastArchivedFinal(provider: RecordedProvider, session: SessionInfo): number | undefined {
  return recordedConversationHistory(provider, session)?.entries.slice().reverse().find(entry => entry.kind === "final")?.createdAt;
}

/** Report observed successes, including the recent visible archive of older runtimes. */
export function lastSuccessfulRecordedTurn(provider: RecordedProvider): number | undefined {
  try {
    const records = conversationRecords(provider);
    const stored = records.reduce((latest, record) => Math.max(latest, record.lastSuccessfulTurnAt ?? 0), 0);
    const legacy = records.filter(record => !record.lastSuccessfulTurnAt && record.session.lastActivityAt > stored).slice(0, 8);
    const latest = legacy.reduce((at, record) => Math.max(at, lastArchivedFinal(provider, record.session) ?? 0), stored);
    return latest || undefined;
  } catch { return undefined; }
}

export function recordedConversationSession(provider: RecordedProvider, sessionId: string): SessionInfo | undefined {
  try {
    const record = readConversation(sessionId, provider); if (!record) return;
    if (record.session.state !== "idle") {
      try { process.kill(record.owner, 0); } catch { record.session.state = "idle"; }
    }
    return record.session;
  } catch { return undefined; }
}

