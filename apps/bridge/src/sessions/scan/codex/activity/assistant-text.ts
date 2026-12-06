/** A standalone browser lifecycle marker is consumed by the host UI. */
export function isBrowserCompletionNotice(value: unknown): boolean {
  return typeof value === "string" && /^::browser-complete\{title="(?:[^"\\\r\n]|\\["\\])+"\}$/.test(value.trim());
}

export function visibleCodexAssistantText(value: unknown): string | undefined {
  return typeof value === "string" && !isBrowserCompletionNotice(value) ? value : undefined;
}
