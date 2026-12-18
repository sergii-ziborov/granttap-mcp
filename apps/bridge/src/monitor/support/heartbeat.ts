import { voiceInboxImporter } from '../../voice-inbox/service';
import { computerDisplayName } from "../../../../../packages/core/computer-name";
import type { RelayClient } from "../../../../../packages/core/relay-client";

/**
 * Liveness cadence, deliberately independent of the catalog scan.
 *
 * The phone calls a computer offline after 90s without evidence. Three
 * heartbeats must fit inside that window so a single dropped frame — or one
 * slow scan — never turns a healthy machine into "Mac offline".
 */
export const HEARTBEAT_INTERVAL_MS = Number(
  process.env.GRANTTAP_MONITOR_HEARTBEAT_MS ?? 10_000,
);

/**
 * Publish liveness only — no scanning, no catalog, no transcripts.
 *
 * Sent transiently: a durable copy would pile up in the relay mailbox and be
 * replayed later as evidence of a machine that has since gone away.
 */
export async function publishHeartbeat(client: RelayClient): Promise<void> {
  await client.send(
    { type: "machine.heartbeat", machine: computerDisplayName(), createdAt: Date.now(), taskQueueImmediate: true,
      taskScheduleControls: true, taskActivityPreviews: true, limitAutoContinue: true, taskAutomations: true,
      taskQueueReorder: true, taskQueueEdit: true, skillShare: true, sessionRestart: true, meshChatMove: true,
      meshChatFolders: true, voiceInbox: process.platform === "darwin", voiceInboxImporter: voiceInboxImporter(),
      voiceInboxSince: process.platform === "darwin" },
    "phone",
    { ttlMs: HEARTBEAT_INTERVAL_MS * 3, reliable: false },
  );
}

/**
 * One durable liveness frame for the moment after pairing.
 *
 * Transient heartbeats are not queued. If the phone joins a few seconds later
 * it would otherwise sit in an empty room and call this computer offline.
 * The hold expires quickly so a machine that then goes away is not replayed
 * as alive.
 */
export const HELD_HEARTBEAT_TTL_MS = 60_000;

export async function publishHeldHeartbeat(client: RelayClient): Promise<void> {
  await client.send(
    { type: "machine.heartbeat", machine: computerDisplayName(), createdAt: Date.now(), taskQueueImmediate: true,
      taskScheduleControls: true, taskActivityPreviews: true, limitAutoContinue: true, taskAutomations: true,
      taskQueueReorder: true, taskQueueEdit: true, skillShare: true, sessionRestart: true, meshChatMove: true,
      meshChatFolders: true, voiceInbox: process.platform === "darwin", voiceInboxImporter: voiceInboxImporter(),
      voiceInboxSince: process.platform === "darwin" },
    "phone",
    { ttlMs: HELD_HEARTBEAT_TTL_MS, reliable: true },
  );
}
