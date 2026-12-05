import type { SessionInfo } from "../../../../../../packages/protocol/schema";
import { recordedConversationHistory } from "../../recorded-conversations";

export function cursorConversationHistory(session: SessionInfo, cursor?: string) {
  return recordedConversationHistory("cursor", session, cursor);
}
