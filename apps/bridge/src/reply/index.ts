import { projectGuidancePrompt } from "../mesh/restrictions/guidance";
/** Deliver phone messages into existing sessions or start a new Codex task. */
import { localTaskTransfers, localTransferContinuations } from "../task-transfer";
import { localRoutingRequests } from '../task-routing/requests';
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { SessionInfo, UserAttachment } from "../../../../packages/protocol/schema";
import type { CodingAgent } from "../../../../packages/protocol/schema";
import { runAntigravity } from "../providers/antigravity";
import { runKimi } from "../providers/kimi";
import { resolveClaudeBinary } from "../providers/claude-bin";
import { parseClaudeResult } from "./payload/claude-result";
import { runCodex, runCodexNew } from "./process/codex-headless";
import { providerEffortArgs } from "./process/provider-effort";
import { configDir, isSessionPaused, loadRuntimeConfig, PAUSED_SESSION_REASON } from "../config";
import { withAttachments, type PreparedAttachments } from "./payload/attachments";
import { abortProcesses, forceStopProcesses, runProcess, yieldRun } from "./process";
import { routingPrompt } from "./payload/routing";
import type { DeliveryOptions, ReplyResult } from "./payload/types";
import { deliveryIntent } from './payload/identity';
import { alongside, chatRunsUnder, phoneMessagesWaiting, queued, runKeyFor } from "./in-flight";
import { NOT_TAKEN, OPEN_INPUT_ARGS, OpenClaudeRun, type RunSettings } from "./open-run";
import { claudeRunSettings, openRunOf } from "./open-run/settings";
import { withoutSurvivor } from "./survival";
import { withQueueNote } from "../task-dispatch/queue-note";
import { claudeAccountOfSession, rememberChatAccount, type AgentAccount } from "../agent-accounts";
import { claudeTranscriptExists } from "../sessions/scan/claude/shared";
import { claudeTurnPermissionMode } from "./process/provider-effort";
import { inExistingFolder } from "./continuation-folder";
import {
  runCursorNew,
  runCursorResume,
  runGrokNew,
  runGrokResume,
} from "./process/provider-headless";
export type { DeliveryOptions, ReplyResult } from "./payload/types";
export { prunePreparedAttachments } from './payload/attachments';
export { hasPendingDeliveries, isDeliveryInFlight, oldestDeliveryStartedAt } from "./in-flight";

export const GENERAL_WORKSPACE = "granttap:general";

export function resolveAgentWorkspace(cwd: string | undefined, agent: CodingAgent): string {
  if (cwd && cwd !== GENERAL_WORKSPACE) return cwd;
  const path = join(configDir(), "workspaces", `general-${agent}`);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

/** New tasks are separate conversations: one long run must not hold back the next. */
export function newTaskDeliveryKey(agent: string, operationKey?: string): string {
  return `__new_${agent}_task__${operationKey ? `:${operationKey}` : ''}`;
}

/**
 * Told the new chat's id once it is known: from then until this first run ends, a message to the chat
 * waits for the run (`chatRunsUnder`), and the chat reads as working, also through a long silent command.
 */
function firstRunOfChat(key: string, onNativeSession?: (sessionId: string) => void): (sessionId: string) => void {
  return sessionId => {
    chatRunsUnder(sessionId, key);
    onNativeSession?.(sessionId);
  };
}

/** Request a stop for owned processes; confirmation arrives only on process exit. */
export function stopDeliveries(sessionId: string): number {
  try { localRoutingRequests().cancel(sessionId); } catch { /* The native stop still runs when storage is unavailable. */ }
  const native = localTaskTransfers().nativeSession({ sessionId } as SessionInfo).sessionId;
  return abortProcesses(sessionId) + (native === sessionId ? 0 : abortProcesses(native));
}

/** A restart from the phone: every run of the chat stopped, and killed when it ignores the stop for 5 seconds. */
export async function forceStopDeliveries(sessionId: string): Promise<{ stopped: number; killed: number }> {
  try { localRoutingRequests().cancel(sessionId); } catch { /* The stop still runs when storage is unavailable. */ }
  const native = localTaskTransfers().nativeSession({ sessionId } as SessionInfo).sessionId;
  const results = await Promise.all([...new Set([sessionId, native])].map(key => forceStopProcesses(key)));
  return results.reduce((sum, item) => ({ stopped: sum.stopped + item.stopped, killed: sum.killed + item.killed }),
    { stopped: 0, killed: 0 });
}

export function deliverToSession(
  session: SessionInfo,
  text: string,
  timeoutMs = 240_000,
  attachments: UserAttachment[] = [],
  options: DeliveryOptions = {},
): Promise<ReplyResult> {
  const transferred = localTransferContinuations().blockReason(session.sessionId);
  if (transferred) return Promise.resolve({ ok: false, error: transferred });
  try {
    const routing = localRoutingRequests().blockReason(session.sessionId);
    if (routing) return Promise.resolve({ ok: false, error: routing });
  } catch { return Promise.resolve({ ok: false, error: 'The automatic transfer journal is unavailable.' }); }
  // A held chat takes no new turn either: the pause is the person's, and a
  // message from the phone would otherwise quietly restart the work.
  if (!options.ignorePause && isSessionPaused(session.sessionId)) {
    return Promise.resolve({ ok: false, error: PAUSED_SESSION_REASON });
  }
  if (session.agent === 'codex') options = { ...options, intentDigest: deliveryIntent(text, attachments, options) };
  const phone = Boolean(options.messageId);
  // Read when the prompt is written: the durable queue's count and the phone messages waiting here behind this one.
  const behind = () => {
    let count = 0;
    try { count = typeof options.queuedBehind === 'function' ? options.queuedBehind() : options.queuedBehind ?? 0; }
    catch { /* An unreadable queue adds no line. */ }
    return count + (phone ? phoneMessagesWaiting(session.sessionId) : 0);
  };
  if (/^transfer-[a-f0-9]{48}$/.test(session.sessionId)) {
    // A moved Task's turn updates the transfer record when it ends, which only this monitor does.
    return withoutSurvivor(() => queued(session.sessionId, async () => (await localTaskTransfers().deliver(
      session.sessionId, text, attachments, { ...options, queuedBehind: behind() }, {
        start: request => {
          const prompt = projectGuidancePrompt(session.projectId, request.text);
          const { provider, cwd, attachments, model, operationKey, effort, onNativeSession } = request;
          if (provider === "grok" || provider === "codex" || provider === "antigravity" || provider === "kimi") {
            const create = { grok: createGrokSession, codex: createCodexSession, antigravity: createAntigravitySession,
              kimi: createKimiSession }[provider];
            return create(prompt, cwd, timeoutMs, attachments, model, operationKey, effort, nativeId => {
              onNativeSession(nativeId);
              options.onAgentActivity?.(nativeId);
            }, options.permissionMode);
          }
          if (provider === "cursor") {
            return createCursorSession(prompt, cwd, timeoutMs, attachments, model, operationKey, effort, onNativeSession);
          }
          // Bound before the first answer: until 0.8.263 a Claude run was not, and its chat was listed twice.
          return createClaudeSession(prompt, cwd, timeoutMs, attachments, model, operationKey, effort,
            onNativeSession, options.permissionMode);
        },
        resume: (native, body, images, settings) => withAttachments(images, body, prepared =>
          runDelivery(native, body, timeoutMs, prepared, settings)),
        opened: (provider, nativeId) => provider !== "claude" || claudeTranscriptExists(nativeId),
      },
    )) ?? { ok: false, error: "The prepared transfer is unavailable." }, phone));
  }
  const afterRun = () => queued(session.sessionId, () => withAttachments(attachments, withQueueNote(text, behind()), (prepared) =>
    runDelivery(session, text, timeoutMs, prepared, options)), phone);
  // The durable queue hands over a waiting message only when its chat is free, or when the person chose Send now.
  const running = openRunOf(session, options, phone);
  return running ? handToRun(running, { session, attachments, text: withQueueNote(text, behind()), options }, afterRun) : afterRun();
}

/**
 * Hands the message to the chat's running process: background work its last turn left goes on, and so does a turn
 * the person sent it into. A process that ended first, or refused the settings, leaves the message to a run of its own.
 */
async function handToRun(run: OpenClaudeRun, message: { session: SessionInfo; attachments: UserAttachment[]; text: string;
  options: DeliveryOptions }, afterRun: () => Promise<ReplyResult>): Promise<ReplyResult> {
  const { session, attachments, text, options } = message;
  run.reserve();
  const handed = await alongside(runKeyFor(session.sessionId) ?? session.sessionId, async () => {
    try {
      return await withAttachments(attachments, text, prepared =>
        run.send(routingPrompt(session, prepared.claudePrompt, options), claudeRunSettings(session, options)));
    } finally { run.release(); }
  });
  if (handed !== NOT_TAKEN) return handed;
  yieldRun([session.sessionId], session.sessionId);
  return afterRun();
}

/** A message from the phone home screen intentionally creates a new task. */
export function createCodexSession(
  text: string,
  cwd?: string,
  timeoutMs = 240_000,
  attachments: UserAttachment[] = [],
  model?: string,
  operationKey?: string,
  effort?: string,
  onNativeSession?: (sessionId: string) => void,
  permissionMode?: string,
): Promise<ReplyResult> {
  const workspace = resolveAgentWorkspace(cwd, "codex");
  const key = newTaskDeliveryKey("codex", operationKey);
  return queued(key, () => withAttachments(attachments, text, (prepared) =>
    runCodexNew(prepared.prompt, workspace, timeoutMs, prepared.images, model, operationKey, effort,
      onNativeSession && firstRunOfChat(key, onNativeSession), permissionMode), timeoutMs));
}

/** Start a persisted non-interactive Claude Code task for local scheduling. */
export function createClaudeSession(
  text: string,
  cwd?: string,
  timeoutMs = 240_000,
  attachments: UserAttachment[] = [],
  model?: string,
  operationKey?: string,
  effort?: string,
  onNativeSession?: (sessionId: string) => void,
  /** The mode the phone chose for this chat; its first turn runs in it, like every later one. */
  permissionMode?: string,
  /** The extra Claude Code account the chat starts in; the computer's default account when absent. */
  account?: AgentAccount,
): Promise<ReplyResult> {
  const workspace = resolveAgentWorkspace(cwd, "claude");
  const key = newTaskDeliveryKey("claude", operationKey);
  return queued(key, () => withAttachments(attachments, text, (prepared) =>
    runClaudeNew(prepared.claudePrompt, workspace, timeoutMs, model, operationKey, effort,
      firstRunOfChat(key, onNativeSession), permissionMode, account),
  ));
}

export function createCursorSession(
  text: string,
  cwd?: string,
  timeoutMs = 240_000,
  attachments: UserAttachment[] = [],
  model?: string,
  operationKey?: string,
  effort?: string,
  onNativeSession?: (sessionId: string) => void,
): Promise<ReplyResult> {
  const workspace = resolveAgentWorkspace(cwd, "cursor");
  const key = newTaskDeliveryKey("cursor", operationKey);
  return queued(key, () => withAttachments(attachments, text, (prepared) =>
    runCursorNew(prepared.claudePrompt, workspace, timeoutMs, model, operationKey, effort, firstRunOfChat(key, onNativeSession)),
  ));
}

export function createGrokSession(
  text: string,
  cwd?: string,
  timeoutMs = 240_000,
  attachments: UserAttachment[] = [],
  model?: string,
  operationKey?: string,
  effort?: string,
  onNativeSession?: (sessionId: string) => void,
  permissionMode?: string,
): Promise<ReplyResult> {
  const workspace = resolveAgentWorkspace(cwd, "grok");
  const key = newTaskDeliveryKey("grok", operationKey);
  return queued(key, () => withAttachments(attachments, text, (prepared) =>
    runGrokNew(prepared.claudePrompt, workspace, timeoutMs, model, operationKey, effort, firstRunOfChat(key, onNativeSession),
      permissionMode),
  ));
}

/** `account`: the Antigravity pod New Task chose (`../agent-pods`); the computer's own agy when absent. */
export function createAntigravitySession(
  text: string, cwd?: string, timeoutMs = 240_000, attachments: UserAttachment[] = [],
  model?: string, operationKey?: string, effort?: string, onNativeSession?: (id: string) => void, permissionMode?: string,
  account?: AgentAccount,
): Promise<ReplyResult> {
  const workspace = resolveAgentWorkspace(cwd, "antigravity");
  const key = newTaskDeliveryKey("antigravity", operationKey);
  return queued(key, () => withAttachments(attachments, text, (prepared) => runAntigravity({
    text: prepared.claudePrompt, historyText: text, attachments: prepared.staged,
    cwd: workspace, timeoutMs, model, effort, key, permissionMode, account,
    onNativeSession: firstRunOfChat(key, onNativeSession) }), timeoutMs));
}

/** `account`: the Kimi Code pod New Task chose (`../agent-pods`); the computer's own `kimi` when absent. */
export function createKimiSession(
  text: string, cwd?: string, timeoutMs = 240_000, attachments: UserAttachment[] = [],
  model?: string, operationKey?: string, _effort?: string, onNativeSession?: (id: string) => void, _permissionMode?: string,
  account?: AgentAccount,
): Promise<ReplyResult> {
  const workspace = resolveAgentWorkspace(cwd, "kimi");
  const key = newTaskDeliveryKey("kimi", operationKey);
  return queued(key, () => withAttachments(attachments, text, (prepared) => runKimi({
    text: prepared.claudePrompt, historyText: text, attachments: prepared.staged, account,
    cwd: workspace, timeoutMs, model, key, onNativeSession: firstRunOfChat(key, onNativeSession) }), timeoutMs));
}

function runDelivery(
  chat: SessionInfo,
  historyText: string,
  timeoutMs: number,
  prepared: PreparedAttachments,
  options: DeliveryOptions,
): Promise<ReplyResult> {
  const session = inExistingFolder(chat);
  const text =session.agent === "codex" ? prepared.prompt : prepared.claudePrompt;
  const routed = routingPrompt(session, text, options);
  if (session.agent === "claude") return runClaude(session, routed, timeoutMs, options);
  if (session.agent === "codex") return runCodex(session, routed, timeoutMs, prepared.images, options);
  if (session.agent === "cursor") return runCursorResume(session, routed, timeoutMs, options.model);
  if (session.agent === "grok") return runGrokResume(session, routed, timeoutMs, options);
  if (session.agent === "antigravity") {
    if (!session.cwd) {
      return Promise.resolve({
        ok: false,
        error: "Open this conversation in Antigravity. GrantTap can observe its activity and continues conversations it started.",
      });
    }
    return runAntigravity({ session, text: routed, cwd: session.cwd,
      historyText: prepared.staged ? historyText : undefined, attachments: prepared.staged,
      timeoutMs, model: options.model ?? session.model, effort: options.effort, permissionMode: options.permissionMode,
      onAgentActivity: options.onAgentActivity });
  }
  if (session.agent === "kimi") {
    if (!session.cwd) return Promise.resolve({ ok: false, error: "This Kimi Code conversation has no folder on this computer." });
    return runKimi({ session, text: routed, cwd: session.cwd,
      historyText: prepared.staged ? historyText : undefined, attachments: prepared.staged,
      timeoutMs, model: options.model ?? session.model, onAgentActivity: options.onAgentActivity });
  }
  return Promise.resolve({ ok: false, error: `unknown agent: ${session.agent}` });
}

/** A run in an account's pod gets its prompt as an argument: the engine's exec passes no input on. */
function claudeRun(sessionId: string, text: string, settings: RunSettings, account: AgentAccount | undefined,
  parse: (stdout: string) => ReplyResult): { args: string[]; open?: OpenClaudeRun } {
  if (account?.pod) return { args: ["--output-format", "json", text] };
  return { args: OPEN_INPUT_ARGS, open: new OpenClaudeRun(sessionId, text, settings, parse) };
}

function runClaude(session: SessionInfo, text: string, timeoutMs: number, options: DeliveryOptions): Promise<ReplyResult> {
  const settings = claudeRunSettings(session, options);
  // Chosen per delivery: the app may have installed a newer Claude Code since.
  const claude = resolveClaudeBinary();
  const account = claudeAccountOfSession(session.sessionId);
  const parse = (stdout: string) => parseClaudeResult(stdout, claude);
  const run = claudeRun(session.sessionId, text, settings, account, parse);
  const args = [
    "-p", "--resume", session.sessionId, ...(settings.disabledMcp ? ["--disallowedTools", settings.disabledMcp] : []),
    ...(settings.model ? ["--model", settings.model] : []),
    ...(settings.permissionMode ? ["--permission-mode", settings.permissionMode] : []),
    ...providerEffortArgs("claude", settings.effort), ...run.args,
  ];
  return runProcess(claude.path, args, session.cwd, timeoutMs, parse,
    undefined, session.sessionId, undefined, { parser: { kind: "claude" }, open: run.open }, account);
}

function runClaudeNew(
  text: string, cwd: string, timeoutMs: number, model?: string, operationKey?: string, effort?: string,
  onNativeSession?: (sessionId: string) => void, permissionMode?: string, account?: AgentAccount,
): Promise<ReplyResult> {
  // The chat is given its id before it starts, so the phone can show the one chat it asked for
  // while the first answer is still being written, instead of a placeholder beside it.
  const sessionId = randomUUID();
  const mode = claudeTurnPermissionMode(permissionMode);
  const claude = resolveClaudeBinary();
  const parse = (stdout: string) => parseClaudeResult(stdout, claude, sessionId);
  const run = claudeRun(sessionId, text, { model, permissionMode: mode, effort }, account, parse);
  const args = ["-p", "--session-id", sessionId, ...(model ? ["--model", model] : []),
    ...(mode ? ["--permission-mode", mode] : []), ...providerEffortArgs("claude", effort), ...run.args];
  // Known before the transcript exists, so the chat's next run, or its compaction, finds its account.
  rememberChatAccount(sessionId, account);
  onNativeSession?.(sessionId);
  return runProcess(claude.path, args, cwd, timeoutMs, parse,
    undefined, operationKey, undefined, { parser: { kind: "claude-new", sessionId }, open: run.open }, account);
}
