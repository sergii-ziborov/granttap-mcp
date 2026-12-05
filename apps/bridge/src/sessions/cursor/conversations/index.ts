import type { SessionInfo } from "../../../../../../packages/protocol/schema";
import { beginRecordedTurn, conversationSessions, recordedConversationSession } from "../../recorded-conversations";
import { CursorConversationTools } from "./tools";
export { cursorConversationHistory } from "./history";

export function beginCursorTurn(input: Parameters<typeof beginRecordedTurn>[1]) {
  return beginRecordedTurn("cursor", input, (prefix, write) => new CursorConversationTools(prefix, write));
}

export function cursorConversationSession(sessionId: string): SessionInfo | undefined {
  return recordedConversationSession("cursor", sessionId);
}

export function mergeCursorConversations(sessions: SessionInfo[]): SessionInfo[] {
  const byId = new Map(sessions.map(session => [session.sessionId, session]));
  for (const saved of conversationSessions()) {
    const current = cursorConversationSession(saved.sessionId)!;
    const native = byId.get(saved.sessionId);
    if (!native) byId.set(saved.sessionId, current);
    else if (current.lastActivityAt >= native.lastActivityAt) byId.set(saved.sessionId, {
      ...native, ...current, title: native.title ?? current.title,
      tokensSession: native.tokensSession, tokensLastTurn: native.tokensLastTurn,
      childThreads: native.childThreads, contextTokensUsed: native.contextTokensUsed,
    });
  }
  return [...byId.values()];
}
