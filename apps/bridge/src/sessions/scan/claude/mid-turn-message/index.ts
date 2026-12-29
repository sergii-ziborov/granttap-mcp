/**
 * A message Claude Code read in the middle of a turn: sent from the phone with Send now, or typed in the terminal
 * while the agent worked. It is journaled as an attachment, not as a user row, so the chat's history showed the
 * answer without the question. Returned as the user row it is; every other row unchanged.
 *
 * The same attachment carries task notifications, messages of other sessions and the host's own notices.
 */
export function withMidTurnMessage(row: any): any {
  const message = row?.type === "attachment" ? row.attachment : undefined;
  if (message?.type !== "queued_command" || message.commandMode !== "prompt" || message.isMeta === true
    || message.origin && message.origin.kind !== "human"
    || typeof message.prompt !== "string" && !Array.isArray(message.prompt)) return row;
  return { ...row, type: "user", message: { role: "user", content: message.prompt } };
}
