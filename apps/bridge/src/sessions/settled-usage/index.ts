import type { SessionInfo } from "../../../../../packages/protocol/schema";
import { recordedClaudeUsageIsCurrent } from "../scan/claude/recorded-usage";
import type { CapabilityObservation } from "../telemetry";

const MAX_CHATS = 512;
/** A chat that says nothing new is still read again now and then. */
const REREAD_MS = 15 * 60_000;

type Settled = { lastActivityAt: number; readAt: number; observations: CapabilityObservation[] };
const settled = new Map<string, Settled>();

/**
 * The tools a chat used, read again only when the chat went on. Every idle chat of the last week had its whole
 * transcript parsed twice a minute to count the same calls: over a gigabyte a minute on the owner's Mac. The same
 * list is returned, so what is derived from it is kept too.
 */
export function settledObservations(session: SessionInfo, read: (session: SessionInfo) => CapabilityObservation[],
  now = Date.now()): CapabilityObservation[] {
  if (session.state !== "idle" || session.backgroundTasks) return read(session);
  const key = `${session.agent}\0${session.sessionId}`, known = settled.get(key);
  if (known && known.lastActivityAt === session.lastActivityAt && now - known.readAt < REREAD_MS
    && now >= known.readAt && recordedClaudeUsageIsCurrent(known.observations)) {
    return known.observations;
  }
  const observations = read(session);
  settled.delete(key);
  if (settled.size >= MAX_CHATS) settled.delete(settled.keys().next().value!);
  settled.set(key, { lastActivityAt: session.lastActivityAt, readAt: now, observations });
  return observations;
}
