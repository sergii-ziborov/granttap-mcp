import { handleTaskTransferCommand } from "../../task-transfer/runtime";
import { handleDeviceManagement } from '../../device-management';
import { handleTaskSchedules } from '../../task-schedules/relay';
import { handleTaskAutomations } from '../../task-automations';
import { handleTaskQueueEdit, handleTaskQueueReorder } from '../../task-dispatch/order';
import { handleQueuedMessage, handleTaskQueueControl } from '../../task-dispatch/direct';
import { handleProjectTransportConfiguration } from '../../task-network/runtime';
import { handleHookTrust } from "../../codex-hook-trust";
import { handleSkillManage } from "../../capabilities/skill-manage";
import { handleSkillShare } from "../../capabilities/skill-share";
import { handleMeshChatFolders, handleMeshChatMove } from "../../mesh/chat-placement";
import { handleConfigurationCommand } from "../../configuration-delivery";
import type { Payload } from "../../../../../packages/protocol/schema";
import type { RelayClient } from "../../../../../packages/core/relay-client";
import { storeAttachment } from "../../delivery/attachment-store";
import { abandonDelivery, beginDelivery, completeDelivery } from "../../delivery";
import { handleToolUpdate } from "../../tools/update-handler";
import { loadRuntimeConfig } from "../../config";
import { localMeshStore } from "../../mesh/local-remote/local";
import { sendProjectPayload } from "../../host/session-keys";
import { handleMeshPayload, requestProjectCapability, invalidateMeshSessionHistory } from "../../mesh/runtime";
import { releaseClaimByPerson, releaseResult } from "../../mesh/admin";
import { handleMeshRepositoryRequest } from "../../mesh/repositories";
import { handleInvocationQuery } from "../../engine/invocation/query";
import { handleProjectKnowledgeQuery } from "../../mesh/knowledge/runtime-read";
import { applyPairingJoin } from "../../pairing";
import { recordPhoneSeen } from "../../pairing/presence";
import { handleProjectPolicySet } from "../../project-policy/runtime";
import { sendDeliveryReceipt } from "./receipts";
import {
  applySessionSetting,
  handleCompact,
  handleConfigSet,
  handleHostGrant,
  handleSessionControl,
  handleSubscription,
} from "./session-commands";
import { handleTaskCreate } from "./task-create";
import { handleInboundUserMessage } from "../message-delivery";
import { publishSessionEvents } from "./catalog";
import { handleWorkingTreeRequest } from "../../working-tree/relay";
import { publishSessionImage } from '../../session-images';
import { publishTaskWorkspace } from '../../task-files/relay';
import { publishHistoryPage } from "../history/pages";
import { requestProjectGraphRefresh } from "../graph-refresh";
import { handleControllerPairRequest, handleInboundKnowledgeWrite } from "../controller-knowledge";
import { acceptPhoneAccountLink } from "../../account-recovery/phone-link";
import { accountServiceOrigin } from "../../account-link-state/origin";
import { approvalForNotification, approvalsStatus } from '../../approvals/state';
import { handleDeliveryReceiptQuery } from '../message-delivery/status-query';
import { handleCodexQuestionReply, publishCodexQuestions, replayCodexQuestion } from '../../codex-questions';
import { handleClaudeOpenQuestionReply, publishClaudeOpenQuestions, replayClaudeOpenQuestion }
  from '../../claude-open-questions';
import { publishedCatalog } from '../../session-catalog';
import { handleChatsRead, handleComputerCheck } from '../../computer-check';
import { handleLiveMapSubscription } from '../../live-map';
import { handleCodeFileQuery } from '../../code-file-sections/relay';
import { voiceInboxMessage } from '../../voice-inbox/service';

export async function handleMonitorMessage(
  client: RelayClient,
  payload: Payload,
  input: {
    leadership: { acquire: () => boolean };
    subscriptions: Set<string>;
    publish: (forceHistory?: boolean) => Promise<void>;
    peerPublicKey?: string;
  },
): Promise<boolean> {
  const { leadership, subscriptions, publish } = input;
    if (payload.type === "pairing.join") {
      return handleInboundPairingJoin(payload);
    }
    recordPhoneSeen(Date.now(), input.peerPublicKey);
    // Codex may start one MCP server per open task. Exactly one instance owns
    // phone routing, so a single phone message can never create duplicate tasks.
    if (!leadership.acquire()) return false;
    const configuration = handlePeerConfiguration(client, payload, input.peerPublicKey, publish);
    if (configuration) return configuration;
    if (payload.type === 'task.schedules') return handleTaskSchedules(client, payload, input.peerPublicKey);
    if (payload.type === 'task.automations') return handleTaskAutomations(client, payload, input.peerPublicKey);
    if (payload.type === 'task.queue.reorder') return handleTaskQueueReorder(client, payload, input.peerPublicKey);
    if (payload.type === 'task.queue.edit') return handleTaskQueueEdit(client, payload, input.peerPublicKey);
    if (payload.type === 'task.queue.control') return handleTaskQueueControl(client, payload, input.peerPublicKey);
    if (payload.type === "knowledge.write") {
      return handleInboundKnowledgeWrite(client, payload, input.peerPublicKey, publish);
    }
    if (payload.type === "user.message") {
      if (payload.queue) return handleQueuedMessage(payload, input.peerPublicKey);
      return handlePhoneUserMessage(client, payload, publish, input.peerPublicKey);
    } else if (payload.type === 'delivery.receipt.query') {
      return handleDeliveryReceiptQuery(client, payload, input.peerPublicKey);
    } else if (payload.type === "user.attachment") {
      // Ahead of its message, so the message itself travels light.
      return storeAttachment(payload, client.room);
    } else if (payload.type === "config.set") {
      await handleConfigurationCommand(client, payload);
      void publish().catch(() => {});
      return true;
    } else if (payload.type === "project.task.create") {
      return handleInboundTaskCreate(client, payload, publish);
    } else if (payload.type === "project.execution.host-grant") {
      handleHostGrant(payload);
      void publish().catch(() => {});
      return true;
    } else if (payload.type === "session.subscribe") {
      return handleInboundSubscription(client, payload, subscriptions, publish, input.peerPublicKey);
    } else if (payload.type === "session.pulses.subscribe") {
      return handleLiveMapSubscription(client, payload, input.peerPublicKey);
    } else if (payload.type === "session.events" || payload.type === "session.image.query" || payload.type === "session.workspace.query") {
      return handleSessionRead(client, payload, input.peerPublicKey);
    } else if (payload.type === "project.code_file.query") {
      return handleCodeFileQuery(client, payload, input.peerPublicKey);
    } else if (payload.type === "session.changes.query" || payload.type === "session.commit") {
      const answered = await handleWorkingTreeRequest(client, payload, input.peerPublicKey);
      if (payload.type === "session.commit") void publish().catch(() => {});
      return answered;
    } else if (payload.type === "sessions.refresh") {
      return handleInboundRefresh(client, payload, publish, input.peerPublicKey);
    } else if (payload.type === "sessions.history.query") {
      await publishHistoryPage(client, payload);
      return true;
    } else if (applySessionSetting(payload)) {
      void publish(true).catch(() => {});
      return true;
    } else if (payload.type === "session.compact") {
      void handleCompact(client, payload, () => { void publish().catch(() => {}); });
      void publish().catch(() => {});
      return true;
    } else if (payload.type === "session.control") {
      return handleInboundSessionControl(client, payload, publish);
    } else if (payload.type === "tool.update") {
      return handleInboundToolUpdate(client, payload, publish);
    } else if (payload.type === "project.policy.set" && loadRuntimeConfig().meshEnabled) {
      return handleProjectPolicySet(client, payload);
    } else if (payload.type === "project.capability.request" && loadRuntimeConfig().meshEnabled) {
      const accepted = requestProjectCapability(payload);
      if (accepted) void publish().catch(() => {});
      return accepted;
    } else if (payload.type === "mesh.knowledge.query" && loadRuntimeConfig().meshEnabled) {
      return handleProjectKnowledgeQuery(client, payload, input.peerPublicKey);
    } else if (payload.type === "mesh.invocation.query" && loadRuntimeConfig().meshEnabled) {
      return handleInvocationQuery(client, payload);
    } else if ((payload.type === "mesh.event" || payload.type === "mesh.snapshot")
      && loadRuntimeConfig().meshEnabled) {
      await handleMeshPayload(client, payload);
      void publish().catch(() => {});
      return true;
    } else if (payload.type === "task.transfer.continue"
      || payload.type === "mesh.handoff.prepare" && loadRuntimeConfig().meshEnabled) {
      return handleTaskTransferCommand(client, payload, () => { void publish().catch(() => {}); });
    } else if (payload.type === "mesh.claim.release" && loadRuntimeConfig().meshEnabled) {
      return handleInboundClaimRelease(client, payload, publish);
    } else if (payload.type === "mesh.repository.query" || payload.type === "mesh.repository.edit") {
      // Answers an edit with "mesh-disabled" when the Mesh is off; a query then goes unanswered.
      return handleMeshRepositoryRequest(client, payload, input.peerPublicKey, () => publish());
    }
    return false;
}

async function handleInboundSessionControl(
  client: RelayClient,
  payload: Extract<Payload, { type: "session.control" }>,
  publish: (forceHistory?: boolean) => Promise<void>,
): Promise<boolean> {
  const refresh = () => { void publish().catch(() => {}); };
  const control = handleSessionControl(client, payload, refresh);
  if (payload.action === "restart") {
    void control.then(refresh).catch(() => {});
  } else {
    await control;
    refresh();
  }
  return true;
}

function handlePhoneUserMessage(client: RelayClient, payload: Extract<Payload, { type: 'user.message' }>,
  publish: (forceHistory?: boolean) => Promise<void>, peerPublicKey?: string) {
  if (payload.requestId?.startsWith('codex-question-')) {
    return handleCodexQuestionReply(client, payload, () => publish(), peerPublicKey);
  }
  return payload.requestId?.startsWith('claude-open-question-')
    ? handleClaudeOpenQuestionReply(client, payload, () => publish(), peerPublicKey)
    : handleInboundUserMessage(client, payload, publish, peerPublicKey);
}

function handlePeerConfiguration(client: RelayClient, payload: Payload, peerPublicKey: string | undefined,
  publish: (forceHistory?: boolean) => Promise<void>): Promise<boolean> | undefined {
  if (payload.type === 'computer.check') return handleComputerCheck(client, payload, peerPublicKey);
  if (payload.type === 'chats.read') {
    return handleChatsRead(client, payload, peerPublicKey, () => { void publish().catch(() => {}); });
  }
  if (payload.type === 'device.manage') return handleDeviceManagement(client, payload, peerPublicKey);
  if (payload.type === 'project.transport.set') {
    return handleProjectTransportConfiguration(client, payload, peerPublicKey);
  }
  if (payload.type === 'controller.pair.request' || payload.type === 'account.machine.link') {
    return handleDeviceEnrollment(client, payload, peerPublicKey);
  }
  if (payload.type === 'provider.hook.trust') {
    return handleHookTrust(client, payload, peerPublicKey, publish);
  }
  if (payload.type === 'skill.share') return handleSkillShare(client, payload, peerPublicKey, publish);
  if (payload.type === 'skill.manage') return handleSkillManage(client, payload, peerPublicKey, publish);
  if (payload.type === 'mesh.chat.move') return handleMeshChatMove(client, payload, peerPublicKey, publish);
  if (payload.type === 'mesh.chat.folders') return handleMeshChatFolders(client, payload, peerPublicKey);
  if (payload.type.startsWith('voice.') || payload.type === 'signin.result') return voiceInboxMessage(payload, peerPublicKey);
  return undefined;
}

function handleDeviceEnrollment(
  client: RelayClient,
  payload: Extract<Payload, { type: "account.machine.link" | "controller.pair.request" }>,
  peerPublicKey?: string,
): Promise<boolean> {
  if (payload.type === "controller.pair.request") {
    return handleControllerPairRequest(client, payload, peerPublicKey);
  }
  const origin = accountServiceOrigin();
  if (!peerPublicKey || !origin) return Promise.resolve(false);
  return acceptPhoneAccountLink(payload, origin).catch(() => false);
}

async function handleInboundClaimRelease(
  client: RelayClient, payload: Extract<Payload, { type: "mesh.claim.release" }>,
  publish: (forceHistory?: boolean) => Promise<void>,
): Promise<boolean> {
  // The person's authority is recorded and answered even when release fails.
  const outcome = releaseClaimByPerson(localMeshStore(), payload);
  await sendProjectPayload(client, releaseResult(payload, outcome), "phone", { ttlMs: 15 * 60_000 })
    .catch(() => {});
  if (outcome.released) void publish().catch(() => {});
  return true;
}

async function handleInboundRefresh(
  client: RelayClient, payload: Extract<Payload, { type: "sessions.refresh" }>,
  publish: (forceHistory?: boolean) => Promise<void>,
  peerPublicKey?: string,
): Promise<boolean> {
  // Notification actions must not wait behind provider scans or graph analysis.
  if (payload.notificationRequestId && peerPublicKey) {
    const approval = approvalForNotification(payload.notificationRequestId);
    if (approval) {
      await client.send(approval, 'phone', { peerPublicKey, reliable: false, wake: false, ttlMs: 90_000 })
        .catch(() => {});
      return true;
    }
  }
  await client.send(approvalsStatus(), 'phone', { peerPublicKey, reliable: false, ttlMs: 90_000 })
    .catch(() => {});
  if (payload.notificationRequestId) {
    const requestId = payload.notificationRequestId;
    await (requestId.startsWith('claude-open-question-') ? replayClaudeOpenQuestion(client, requestId, peerPublicKey)
      : replayCodexQuestion(client, requestId, peerPublicKey)).catch(() => false);
    return true;
  }
  const known = publishedCatalog(client);
  const sessions = known ? [...known.sessions, ...(known.history ?? [])] : [];
  await publishCodexQuestions(client, sessions, { replay: true, peerPublicKey }).catch(() => {});
  await publishClaudeOpenQuestions(client, sessions, { replay: true, peerPublicKey }).catch(() => {});
  // An explicit refresh may pay for the full history scan; routine Mesh
  // snapshots use the cached history and fresh live sessions.
  invalidateMeshSessionHistory();
  if (payload.graphProjectId && loadRuntimeConfig().meshEnabled) {
    requestProjectGraphRefresh(client, payload.graphProjectId, undefined, payload.graphAnalysisRequestId);
  }
  void publish(true).catch(() => {});
  return true;
}

function handleInboundToolUpdate(
  client: RelayClient, payload: Extract<Payload, { type: "tool.update" }>,
  publish: (forceHistory?: boolean) => Promise<void>,
): boolean {
  // Minutes long, so the relay loop does not wait on it. The phone sees the
  // intermediate status and the result when the update lands.
  void handleToolUpdate(
    (result) => client.send(result, "phone", { ttlMs: 15 * 60_000 }), payload,
  ).catch(() => {}).finally(() => { void publish().catch(() => {}); });
  void publish().catch(() => {});
  return true;
}

function handleInboundPairingJoin(payload: Extract<Payload, { type: "pairing.join" }>): boolean {
  const result = applyPairingJoin(payload);
  if (result === "adopted" && process.env.GRANTTAP_MONITOR_PRIMARY === "1") {
    setImmediate(() => process.exit(0));
  }
  return true;
}

async function handleInboundTaskCreate(
  client: RelayClient, payload: Extract<Payload, { type: "project.task.create" }>,
  publish: (forceHistory?: boolean) => Promise<void>,
): Promise<boolean> {
  const state = beginDelivery(payload.operationId);
  if (state === "completed") {
    await sendDeliveryReceipt(client, payload.operationId, "accepted");
    return true;
  }
  if (state === "processing") return false;
  try {
    const admission = await handleTaskCreate(client, payload);
    if (admission.status === "rejected") {
      abandonDelivery(payload.operationId);
      await sendDeliveryReceipt(client, payload.operationId, "rejected", admission.error);
      return true;
    }
    completeDelivery(payload.operationId);
    await sendDeliveryReceipt(client, payload.operationId, "accepted");
    void publish().catch(() => {});
    return true;
  } catch {
    abandonDelivery(payload.operationId);
    return false;
  }
}

function handleInboundSubscription(
  client: RelayClient, payload: Extract<Payload, { type: "session.subscribe" }>,
  subscriptions: Set<string>, publish: (forceHistory?: boolean) => Promise<void>,
  peerPublicKey?: string,
): boolean {
  // An app that subscribes waits for transcripts to be sent: this phone went back to an earlier one.
  if (payload.active && peerPublicKey) client.audience?.asksItself(peerPublicKey, false);
  // The transcript goes first, before a potentially slow catalog rescan.
  void publishSessionEvents(client, payload.sessionId, undefined, undefined, { peerPublicKey }).catch(() => false);
  if (handleSubscription(subscriptions, payload)) {
    void publish().catch(() => {});
  }
  return true;
}

async function handleSessionRead(client: RelayClient,
  payload: Extract<Payload, { type: 'session.events' | 'session.image.query' | 'session.workspace.query' }>,
  peerPublicKey?: string): Promise<boolean> {
  if (payload.type === 'session.workspace.query') await publishTaskWorkspace(client, payload, peerPublicKey);
  else if (payload.type === 'session.image.query') await publishSessionImage(client, payload, peerPublicKey);
  else await publishSessionEvents(client, payload.sessionId, undefined, payload.threadId,
    { ...payload, peerPublicKey }).catch(() => false);
  return true;
}
