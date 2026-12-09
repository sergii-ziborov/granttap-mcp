/**
 * The person's latest request in each chat, read from its transcript, kept for the Lock Screen card.
 *
 * 2026-12-09: the card named a chat by its first message or Claude's title, while the phone's list names
 * it by the person's latest request. It stays in this process and is never published in the catalog.
 */
const requests = new Map<string, string>();
const KEPT = 512;

export function rememberLatestRequest(sessionId: string, request: string | undefined): void {
  if (!request) return;
  requests.delete(sessionId);
  requests.set(sessionId, request);
  for (const oldest of requests.keys()) {
    if (requests.size <= KEPT) break;
    requests.delete(oldest);
  }
}

export function latestRequest(sessionId: string): string | undefined {
  return requests.get(sessionId);
}
