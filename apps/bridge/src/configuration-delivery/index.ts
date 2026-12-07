import type { ConfigSet } from "../../../../packages/protocol/schema";
import type { RelayClient } from "../../../../packages/core/relay-client";
import { resolvedFromOutcome, sendApprovalResolved } from "../approvals/state";
import { autoAcceptLevelFor } from "../config";
import { handleConfigSet } from "../monitor/handlers/session-commands";
import { releaseGrantedApproval } from "../task-automation/controller-grant";

/** A receipt reports effective computer policy, independently of a slow catalog scan. */
export async function handleConfigurationCommand(client: RelayClient, message: ConfigSet): Promise<void> {
  const result = handleConfigSet(message);
  // The request the rule was chosen from: its waiting hook reads this answer
  // from the shared registry, and the phone closes its card.
  const released = result.kind === "rejected" ? undefined : releaseGrantedApproval(message.autoAcceptSession, Date.now());
  if (released?.outcome) {
    await sendApprovalResolved(client, resolvedFromOutcome(released.outcome, released.request)).catch(() => {});
  }
  if (!message.operationId) return;
  await client.send({ type: "config.command.result", operationId: message.operationId,
    ok: result.kind !== "rejected",
    ...(result.kind === "rejected" ? { reason: result.reason } : { revision: result.revision }),
    sessionId: message.autoAcceptSession?.sessionId,
    level: message.autoAcceptSession?.sessionId
      ? autoAcceptLevelFor(message.autoAcceptSession.sessionId) : undefined,
    createdAt: Date.now() }, "phone", { ttlMs: 60_000 });
}
