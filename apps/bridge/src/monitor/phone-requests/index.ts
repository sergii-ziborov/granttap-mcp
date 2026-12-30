import { runtimeWorkTracker } from "../../runtime-updates/readiness";
import { deviceManagementWorkActive, providerLogins } from '../../device-management';
import { RelayClient } from "../../../../../packages/core/relay-client";
import type { Payload } from "../../../../../packages/protocol/schema";
import { monitorLeadership } from "../support/leadership";
import { approvalsStatus } from "../../approvals/state";
import { confirmPendingController } from "../../pairing/controllers";
import { recordControllerName } from "../../pairing/presence";
import { blockingDeliveries } from "../../reply/in-flight";
import { adoptedRunsSettling } from "../../reply/survival/adoption";
import type { UpdateBlocker } from "../../runtime-updates/drain";
import { handleMonitorMessage } from "../handlers/inbound";
import { lateAnswersSending, lateRunsSettling } from "../message-delivery/acceptance";
import { replayNativeQuestions } from '../open-questions';
import { phoneWatch } from '../../phone-watch';
import { droppedRequestLog } from '../dropped-requests';
import { watchStorage } from "../relay-link";

/** Phone payloads go to the monitor's router; a request it drops is said in one line (`dropped-requests`). */
export function listenToPhones(client: RelayClient, input: { leadership: ReturnType<typeof monitorLeadership>;
  storage?: ReturnType<typeof watchStorage>;
  subscriptions: Set<string>; publish: (forceHistory?: boolean) => Promise<void>; work: ReturnType<typeof monitorWork> }) {
  const { leadership, subscriptions, publish, work } = input;
  const dropped = droppedRequestLog();
  // Every MCP server hears the phone too; only the one that routes says what it could not take.
  const offUnreadable = client.onUnreadable?.((frame) => { if (leadership.acquire()) dropped.unreadable(frame); });
  const off = client.onMessage((payload: Payload, peerPublicKey) => work.run(async () => {
    if (peerPublicKey) phoneWatch.heard(peerPublicKey, payload.type === "computer.check" || payload.type === "chats.read");
    if (payload.type === "hello" && payload.role === "phone") {
      confirmPendingController(client.room, peerPublicKey);
      recordControllerName(peerPublicKey, payload.deviceName);
      if (leadership.acquire()) {
        await client.send(approvalsStatus(), 'phone', { peerPublicKey, reliable: false, ttlMs: 90_000 })
          .catch(() => {});
        await replayNativeQuestions(client, peerPublicKey);
      }
    }
    try {
      return await handleMonitorMessage(client, payload, { leadership, subscriptions, publish, peerPublicKey });
    } catch (error) {
      input.storage?.failed(error);
      if (leadership.acquire()) dropped.unanswered(payload.type, error);
      return false;
    }
  }));
  return () => { offUnreadable?.(); off(); };
}

/** Work a runtime update waits for. A run a newer monitor can take over is not among it (`reply/survival`). */
export function monitorWork() {
  return runtimeWorkTracker(() => blockingDeliveries().length > 0 || lateRunsSettling() || adoptedRunsSettling()
    || approvalsStatus().pending.length > 0 || providerLogins.active() || deviceManagementWorkActive());
}

const NEW_TASK = /^__new_([a-z]+)_task__/;

export function updateBlockers(commands: number): UpdateBlocker[] {
  const pending = approvalsStatus().pending.length;
  return [
    ...blockingDeliveries().map(({ key, since }): UpdateBlocker => {
      const agent = NEW_TASK.exec(key)?.[1];
      return agent ? { kind: "run", newTask: agent, since } : { kind: "run", sessionId: key.slice(0, 256), since };
    }),
    ...(lateAnswersSending() || adoptedRunsSettling() ? [{ kind: "answer" as const }] : []),
    ...(pending ? [{ kind: "approval" as const, count: pending }] : []),
    ...(providerLogins.active() ? [{ kind: "sign-in" as const }] : []),
    ...(deviceManagementWorkActive() ? [{ kind: "maintenance" as const }] : []),
    ...(commands ? [{ kind: "command" as const, count: commands }] : []),
  ];
}
