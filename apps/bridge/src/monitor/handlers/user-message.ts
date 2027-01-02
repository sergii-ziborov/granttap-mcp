import { projectGuidancePrompt } from "../../mesh/restrictions/guidance";
import { withQueueNote } from "../../task-dispatch/queue-note";
import type { UserAttachment, UserMessage } from "../../../../../packages/protocol/schema";
import { ATTACHMENT_MISSING_ERROR } from "../../../../../packages/protocol/schema";
import type { RelayClient } from "../../../../../packages/core/relay-client";
import { takeAttachment } from "../../delivery/attachment-store";
import { loadRuntimeConfig } from "../../config";
import { deliveryRoutingError } from "../../capabilities";
import {
  createClaudeSession,
  createAntigravitySession,
  createKimiSession,
  createCodexSession,
  createCursorSession,
  createGrokSession,
  deliverToSession,
  newTaskDeliveryKey,
  type ReplyResult,
} from "../../reply";
import { evaluateCreateTask, taskAdmissionRefusalCode, type TaskAdmissionRefusalCode } from "../../mesh/tasks/create-task";
import { sendSessionPayload } from "../../host/session-keys";
import { deliveryTarget } from "../../sessions";
import { publishedSession } from "../../session-catalog";
import { localTaskOrigins, type TaskOriginRegistry, type TaskOriginScope } from '../../task-origins';
import { agentEventForUserMessage, sendDeliveryReceipt } from "./receipts";
import { prepareTaskAttachments, resolveMessageAttachments } from "./receipts";
import { refuseNewTask } from "../message-delivery/new-task-refusal";
import { reportMessageAgentActivity } from '../message-delivery/activity';
import { ACCEPTANCE_WINDOW_MS, acceptWhenStarted, PHONE_RUN_LIMIT_MS } from "../message-delivery/acceptance";
import { chatReplyHandle, newTaskHandle, sentMessage, settleChatReply, settleNewTask } from "../message-delivery/late-results";
import { retryPrelaunch } from "../../reply/prelaunch";
import { withSurvivor } from "../../reply/survival";
import { lineageAgent } from "../../started-by/headless";
import { rememberStartedLinks } from "../../started-by/links";
import { AGENT_NAMES, agentAccount, type AgentAccount } from "../../agent-accounts";

function resourceWaitNotice(messageId: string | undefined, say: (text: string) => Promise<unknown>) {
  let told = false;
  return (reason: string) => {
    if (told) return;
    told = true;
    if (messageId) process.stderr.write(`[monitor] Message ${messageId} waiting to start: ${reason}.\n`);
    void say(`Waiting to start because ${reason}. GrantTap will retry automatically.`);
  };
}

const providerNames = {
  claude: "Claude Code", codex: "Codex", cursor: "Cursor", grok: "Grok Build", antigravity: "Google Antigravity",
  kimi: "Kimi Code",
};

const hasAccounts = (agent: keyof typeof providerNames): agent is keyof typeof AGENT_NAMES => agent in AGENT_NAMES;

/**
 * Why the account New Task chose cannot start this chat: gone, or another agent's. Accounts matter only for a new
 * chat of an agent that has them (Claude Code; Kimi Code and Antigravity pods); another agent ignores the field.
 */
function accountRefusal(agent: keyof typeof providerNames, id: string | undefined): string | undefined {
  if (!id || !hasAccounts(agent)) return undefined;
  const account = agentAccount(id);
  if (!account) return `This ${AGENT_NAMES[agent]} account is no longer on this computer. Choose another one in New Task.`;
  const own = AGENT_NAMES[account.agent];
  return account.agent === agent ? undefined : `${account.label} is a ${own} account. Choose it under ${own} in New Task.`;
}

/** Why New Task's provider, or the account it chose, cannot start a task here; nothing when it can. */
function unavailableReason(agent: keyof typeof providerNames, message: UserMessage): string | undefined {
  if (loadRuntimeConfig().providerSettings[agent] === false) return `${providerNames[agent]} is disabled in GrantTap Settings.`;
  return accountRefusal(agent, message.account);
}

/** One provider launch for a phone task, with the model, effort, mode and account New Task chose. */
function launchProviderTask(prompt: string, cwd: string | undefined, attachments: UserAttachment[],
  message: UserMessage, started: (sessionId: string) => void): Promise<ReplyResult> {
  const agent = message.agent ?? "codex";
  const refused = accountRefusal(agent, message.account);
  if (refused) return Promise.resolve({ ok: false, error: refused });
  const account: AgentAccount | undefined = hasAccounts(agent) ? agentAccount(message.account) : undefined;
  if (agent === "claude") {
    return createClaudeSession(prompt, cwd, PHONE_RUN_LIMIT_MS, attachments, message.model, message.messageId,
      message.effort, started, message.permissionMode, account);
  }
  if (agent === "codex") {
    return createCodexSession(prompt, cwd, PHONE_RUN_LIMIT_MS, attachments, message.model, message.messageId,
      message.effort, started, message.permissionMode);
  }
  if (agent === "cursor") {
    return createCursorSession(prompt, cwd, PHONE_RUN_LIMIT_MS, attachments, message.model,
      message.messageId, message.effort, started);
  }
  // The mode New Task chose holds from the chat's first turn, not only from its second.
  return { grok: createGrokSession, antigravity: createAntigravitySession, kimi: createKimiSession }[agent](prompt, cwd,
    PHONE_RUN_LIMIT_MS, attachments, message.model, message.messageId, message.effort, started, message.permissionMode,
    account);
}

async function startNewAgentTask(input: {
  client: RelayClient;
  message: UserMessage;
  say: (text: string, sessionId?: string, wake?: boolean, kind?: "status" | "response") => Promise<unknown>;
  onProcessing?: () => Promise<void>;
  origin?: { registry: TaskOriginRegistry; scope: TaskOriginScope };
  peerPublicKey?: string;
  queuedBehind?: () => number;
  onTaskAdmissionRefusal?: (code: TaskAdmissionRefusalCode) => void;
}): Promise<"accepted" | "rejected"> {
  const { client, message, say, origin } = input;
  const agent = message.agent ?? "codex";
  const displayName = providerNames[agent];
  const refuse = (reason: string, code?: TaskAdmissionRefusalCode) => {
    if (code) input.onTaskAdmissionRefusal?.(code);
    return refuseNewTask({ client, message, displayName, reason, say,
      origin: input.origin, peerPublicKey: input.peerPublicKey });
  };
  const unavailable = unavailableReason(agent, message);
  if (unavailable) return refuse(unavailable, "provider_unavailable");
  const requestedCwd = message.cwd?.trim();
  let admittedProjectId: string | undefined;
  if (requestedCwd) {
    const admitted = evaluateCreateTask({
      cwd: requestedCwd, agent, model: message.model,
      projectId: message.projectId,
      hostOnline: client.isConnected,
    });
    if (!admitted.ok) return refuse(admitted.detail, taskAdmissionRefusalCode(admitted.reason));
    admittedProjectId = admitted.projectId;
    if ("queued" in admitted && admitted.queued) {
      // The phone's durable outbox retries after reconnect. This monitor has
      // no worker for its separate pinned-task queue, so do not launch here.
      process.stderr.write(`[monitor] A new ${displayName} task waits for its pinned host to come online.\n`);
      return "rejected";
    }
  }
  const wait = resourceWaitNotice(message.messageId, text => say(text, undefined, true, "status"));
  const retryKey = newTaskDeliveryKey(agent, message.messageId);
  const resolved = await retryPrelaunch(() => prepareTaskAttachments(message, client.room), PHONE_RUN_LIMIT_MS, retryKey, wait);
  if (!resolved.ok) {
    if (!message.messageId) return refuse(ATTACHMENT_MISSING_ERROR);
    // The phone has the original bytes and can retry this transport attempt.
    // Leave the task origin pending for messages that already depend on it.
    await sendDeliveryReceipt(client, message.messageId, 'rejected', ATTACHMENT_MISSING_ERROR, undefined,
      input.peerPublicKey);
    return 'rejected';
  }
  const admission = await retryPrelaunch(() => origin?.registry.begin(origin.scope,
    { ...message, attachments: resolved.attachments, attachmentRefs: undefined }), PHONE_RUN_LIMIT_MS, retryKey, wait);
  if (admission && admission.state !== 'started') {
    await say(admission.state === 'ready' ? 'This task has already been created.'
      : 'The original task is being created or needs confirmation before it can be retried.',
      admission.sessionId, false, 'status');
    return ['ready', 'waiting'].includes(admission.state) ? 'accepted' : 'rejected';
  }
  try { await retryPrelaunch(() => input.onProcessing?.(), PHONE_RUN_LIMIT_MS, retryKey, wait); }
  catch (error) {
    if (input.origin) input.origin.registry.abandonBeforeStart(input.origin.scope);
    throw error;
  }
  void say(`Creating a new ${displayName} task…`, undefined, false, "status");
  // Link the new chat as soon as its provider confirms the start.
  const started = (sessionId: string) => {
    try { input.origin?.registry.started(input.origin.scope, sessionId); } catch { /* The run's end records it. */ }
    resolved.release();
    linkStartedFromPhone(agent, sessionId, message.startedBy);
    if (agent === 'codex') void say('Codex started working.', sessionId, false, 'status').catch(() => {});
    if (agent === 'antigravity') void say('Google Antigravity opened the conversation.', sessionId, false, 'status').catch(() => {});
    if (agent === 'kimi') void say('Kimi Code opened the conversation.', sessionId, false, 'status').catch(() => {});
  };
  // Follow-ups written before this chat existed reach it after its first turn.
  const prompt = projectGuidancePrompt(admittedProjectId, withQueueNote(message.text, input.queuedBehind?.()));
  const outcome = { message: sentMessage(message), peerPublicKey: input.peerPublicKey, displayName,
    origin: input.origin?.scope };
  // The run can outlive this monitor; the handle says how its answer reaches the phone then.
  const handle = newTaskHandle(outcome);
  handle.onResourceWait = wait;
  let run: Promise<ReplyResult>;
  try {
    run = withSurvivor(handle, () => launchProviderTask(prompt, requestedCwd, resolved.attachments, message, started)).catch(() => {
      input.origin?.registry.complete(input.origin.scope, { ok: true });
      return { ok: false, error: 'The provider task stopped unexpectedly.' } as ReplyResult;
    });
  } catch {
    input.origin?.registry.complete(input.origin.scope, { ok: false });
    return refuse(`Could not create a ${displayName} task on this computer.`);
  }
  const settle = (result: ReplyResult, late: boolean) => {
    if (result.ok || result.delivery === 'native') resolved.release();
    if (result.ok && result.sessionId) linkStartedFromPhone(agent, result.sessionId, message.startedBy);
    return settleNewTask(client, outcome, result, late);
  };
  const early = await acceptWhenStarted(run, (result) => settle(result, true), ACCEPTANCE_WINDOW_MS, handle);
  if (early === "started") return "accepted";
  await settle(early, false);
  return early.ok || early.delivery === 'native' ? "accepted" : "rejected";
}

export async function handleUserMessage(
  client: RelayClient,
  message: UserMessage,
  onProcessing?: () => Promise<void>,
  peerPublicKey?: string,
  native?: { messageId: string; questionReply: true },
  /** `afterStart`: the agent's run was started and failed at once. */
  onRefusal?: (error: string, afterStart?: boolean) => Promise<void>,
  /** Phone messages queued for the same chat behind this one; the prompt says how many. */
  queuedBehind?: () => number,
  onTaskAdmissionRefusal?: (code: TaskAdmissionRefusalCode) => void,
): Promise<"accepted" | "rejected"> {
  const say = (text: string, sessionId?: string, wake = false, kind: "status" | "response" = "response") => {
    const payload = agentEventForUserMessage(message, text, sessionId, kind);
    const options = { ttlMs: 15 * 60_000, wake: wake || undefined, peerPublicKey };
    return (sessionId
      ? sendSessionPayload(client, payload, sessionId, "phone", options)
      : client.send(payload, "phone", options)).catch(() => {});
  };
  const refuse = async (error: string, wake = false): Promise<"rejected"> => {
    await onRefusal?.(error);
    await say(error, message.sessionId, wake);
    return "rejected";
  };
  if (!message.sessionId) {
    const origin = message.taskOriginId && peerPublicKey ? {
      registry: localTaskOrigins(),
      scope: { room: client.room, peerPublicKey, originMessageId: message.taskOriginId },
    } : undefined;
    return startNewAgentTask({ client, message, say, onProcessing, origin, peerPublicKey, queuedBehind, onTaskAdmissionRefusal });
  }
  const resolved = resolveMessageAttachments(message, (attachmentId) => takeAttachment(attachmentId, client.room));
  if (!resolved.ok) {
    if (message.messageId) {
      await sendDeliveryReceipt(client, message.messageId, "rejected", ATTACHMENT_MISSING_ERROR, message.sessionId, peerPublicKey);
    }
    return "rejected";
  }
  const attachments = resolved.attachments;

  // The catalog this monitor last published already names the chat. A full
  // provider scan blocks the event loop for seconds on a large transcript set,
  // so it runs only for a chat newer than that catalog.
  const target = await deliveryTarget(publishedSession(client, message.sessionId), message.sessionId);
  if (!target) return refuse("This task is no longer available on the computer.");

  const settings = loadRuntimeConfig().providerSettings;
  if (target.agent in settings
    && settings[target.agent as keyof typeof settings] === false) {
    return refuse("This agent is disabled in GrantTap Settings.", true);
  }

  const routingError = deliveryRoutingError(target, message);
  if (routingError) return refuse(routingError);

  // No "sent, waiting" line from a middleman: the delivery receipt already
  // marks the person's bubble, and the next words in the chat are the answer.
  await onProcessing?.();
  const reply = { message: sentMessage(message), peerPublicKey, target, startedAt: Date.now() };
  // The run can outlive this monitor; the handle says how its answer reaches the phone then.
  const handle = chatReplyHandle(reply);
  handle.onResourceWait = resourceWaitNotice(message.messageId, text => say(text, target.sessionId, true, "status"));
  const run = withSurvivor(handle, () => deliverToSession(target, message.text, PHONE_RUN_LIMIT_MS, attachments, {
    messageId: native?.messageId ?? message.messageId,
    questionReply: native?.questionReply,
    onAgentActivity: () => reportMessageAgentActivity(client, message, peerPublicKey),
    preferredMcp: message.preferredMcp,
    skill: message.skill,
    model: message.model,
    permissionMode: message.permissionMode,
    effort: message.effort, queuedBehind,
  }));
  const settle = (result: ReplyResult, late: boolean) => settleChatReply(client, reply, result, late);
  const early = await acceptWhenStarted(run, (result) => settle(result, true), ACCEPTANCE_WINDOW_MS, handle);
  if (early === "started") return "accepted";
  await settle(early, false);
  if (!early.ok && early.delivery !== 'native') await onRefusal?.(early.error, true);
  return early.ok || early.delivery === 'native' ? "accepted" : "rejected";
}

/**
 * A chat the phone started for another one ("Run in a sub-chat") is linked beneath it as soon as
 * its provider names it, the way a run a chat started from its shell is: the phone then draws it
 * in that chat's tree. The first link of a chat stands; a link to itself is ignored.
 */
export function linkStartedFromPhone(agent: string, sessionId: string, parent: UserMessage["startedBy"]): void {
  if (!parent || !lineageAgent(agent) || (parent.agent === agent && parent.sessionId === sessionId)) return;
  try {
    rememberStartedLinks([{ agent, sessionId, parent: { agent: parent.agent, sessionId: parent.sessionId },
      source: "process", at: Date.now() }]);
  } catch { /* The chat still runs; it is only drawn on its own. */ }
}
