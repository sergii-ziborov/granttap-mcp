import type { SessionInfo } from "../../../../../packages/protocol/schema";
import { loadRuntimeConfig } from "../../config";
import { resolveCodexExecutionBinary } from "../../providers/codex-bin";
import { codexApprovalArgs } from "../../providers/codex-approval";
import { codexLogPathForSession, isBrowserCompletionNotice } from "../../sessions/scan/codex";
import { runProcess, type ProviderAdmission } from ".";
import { providerEffortArgs, resumedEffort } from "./provider-effort";
import type { DeliveryOptions, ReplyResult } from "../payload/types";
import { continueCodexQuestion, deliverToCodexDesktop, nativeQuestionAttachmentEnvelope } from '../../codex-desktop';

/**
 * A Codex run's answer from `exec --json`. An `error` item is a notice, not the turn's end: resuming a chat with
 * another model than it was recorded with adds one, and the answer that followed it was reported as a failure
 * (3 December 2026). A turn that completed with an answer is that answer; `turn.failed` is always a failure.
 */
export function parseCodexJsonl(stdout: string, fallbackSessionId?: string): ReplyResult {
  let lastMessage = "";
  let sessionId = fallbackSessionId;
  let structured = false;
  let failure = "";
  let turnFailure = "";
  let completed = false;
  let browserCompleted = false;
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as {
        type?: string;
        thread_id?: string;
        session_id?: string;
        item?: { type?: string; text?: string; message?: string };
        error?: { message?: string } | string;
      };
      structured = true;
      if (event.type === "thread.started") {
        sessionId = event.thread_id ?? event.session_id ?? sessionId;
      }
      if (event.item?.type === "agent_message" && typeof event.item.text === "string") {
        if (isBrowserCompletionNotice(event.item.text)) browserCompleted = true;
        else lastMessage = event.item.text;
      }
      if (event.type === "turn.completed") completed = true;
      if (event.type === "error" || event.type === "turn.failed" || event.item?.type === "error") {
        failure = (typeof event.error === "string" ? event.error : event.error?.message)
          ?? event.item?.message ?? (event as { message?: string }).message ?? "Codex reported an error.";
        if (event.type === "turn.failed") turnFailure = failure;
      }
    } catch {
      // Ignore non-JSON diagnostic lines.
    }
  }
  if (turnFailure) return { ok: false, error: turnFailure.slice(0, 500) };
  if (completed && lastMessage) return { ok: true, text: lastMessage.slice(0, 4000), sessionId };
  if (failure) return { ok: false, error: failure.slice(0, 500) };
  if (completed && browserCompleted && sessionId) return { ok: true, text: "", sessionId };
  if (lastMessage) return { ok: true, text: lastMessage.slice(0, 4000), sessionId };
  if (structured) return { ok: false, error: "Codex returned no agent message." };
  const trimmed = stdout.trim();
  return trimmed
    ? { ok: true, text: trimmed.slice(0, 4000), sessionId }
    : { ok: false, error: "Codex returned an empty response." };
}

export async function runCodex(
  session: SessionInfo,
  text: string,
  timeoutMs: number,
  images: string[] = [],
  options: DeliveryOptions = {},
): Promise<ReplyResult> {
  const native = await deliverToCodexDesktop({ session, text, images, options, timeoutMs });
  if (native) return native;
  if (options.nativeOnly) return { ok: false, error: 'Open this conversation in Codex to answer its question.' };
  if (options.questionReply) return continueCodexQuestion(session.sessionId, options,
    () => resumeCodex(session, nativeQuestionAttachmentEnvelope(text), timeoutMs, images, options));
  return resumeCodex(session, text, timeoutMs, images, options);
}

async function resumeCodex(session: SessionInfo, text: string, timeoutMs: number,
  images: string[], options: DeliveryOptions): Promise<ReplyResult> {
  const configured = loadRuntimeConfig().sessionAccess[session.sessionId];
  const disabledMcp = loadRuntimeConfig().sessionMcpDisabled[session.sessionId] ?? [];
  const sandbox = configured === "read-only"
    ? "read-only"
    : configured === "workspace"
      ? "workspace-write"
      : configured === "full"
        ? "danger-full-access"
        : null;
  const accessArgs = sandbox ? ["-c", `sandbox_mode="${sandbox}"`] : [];
  const mcpArgs = disabledMcp.flatMap((name) => [
    "-c",
    `mcp_servers.${tomlKey(name)}.enabled=false`,
  ]);
  // The chat goes on with its own model unless the phone chose one: without it Codex resumed a gpt-6.2-sol chat
  // with the configured default, gpt-6.1-sol, and said so in an error item (3 December 2026).
  const model = options.model ?? session.model;
  const modelArgs = model ? ["-m", model] : [];
  const imageArgs = images.flatMap((path) => ["-i", path]);
  const args = [
    "exec", "resume", ...accessArgs, ...codexApprovalArgs(options.permissionMode, configured), ...mcpArgs, ...modelArgs,
    ...providerEffortArgs("codex", resumedEffort("codex", session, options)), ...imageArgs,
    session.sessionId, "--json", "--skip-git-repo-check", "-",
  ];
  const result = await runProcess(
    resolveCodexExecutionBinary(),
    args,
    session.cwd,
    timeoutMs,
    (stdout) => parseCodexJsonl(stdout, session.sessionId),
    text,
    session.sessionId,
    options.onAgentActivity && codexTurnAdmission(options.onAgentActivity, session.sessionId),
    { parser: { kind: "codex", sessionId: session.sessionId } },
  );
  return codexOwnerConflict(result);
}

/** Codex refuses a second writer for a chat its desktop app holds open. */
export function codexOwnerConflict(result: ReplyResult): ReplyResult {
  return !result.ok && /thread-store conflict|already has an active writer/i.test(result.error)
    ? { ok: false, error: CODEX_APP_HOLDS_CHAT }
    : result;
}

/** Queued messages wait while the app holds the chat (`codex-desktop/writer-lock`); this is the race that is left. */
export const CODEX_APP_HOLDS_CHAT = 'The Codex app on the computer has this chat open, and Codex lets only one '
  + 'program write to a chat. Quit the Codex app, or wait until it lets go of the chat, and send the message again.';

/** Whether Codex reported the end of its turn, as `exec --json` does when it finishes or fails. */
export function codexFinished(stdout: string): boolean {
  return stdout.split("\n").some((line) => {
    try {
      const type = (JSON.parse(line) as { type?: string }).type;
      return type === "turn.completed" || type === "turn.failed" || type === "error";
    } catch { return false; }
  });
}

function tomlKey(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function runCodexNew(
  text: string,
  cwd: string,
  timeoutMs: number,
  images: string[] = [],
  model?: string,
  operationKey?: string,
  effort?: string,
  onNativeSession?: (sessionId: string) => void,
  permissionMode?: string,
): Promise<ReplyResult> {
  // This is the supported non-interactive Codex path. It preserves the user's
  // normal sandbox, approval, hooks, model, and auth configuration.
  const imageArgs = images.flatMap((path) => ["-i", path]);
  const args = ["exec", ...codexApprovalArgs(permissionMode), ...(model ? ["-m", model] : []),
    ...providerEffortArgs("codex", effort), ...imageArgs,
    "--json", "--skip-git-repo-check", "-"];
  return runProcess(resolveCodexExecutionBinary(), args, cwd, timeoutMs, parseCodexJsonl, text, operationKey,
    onNativeSession && codexTurnAdmission(onNativeSession), { parser: { kind: "codex" } });
}

/** A thread ID alone does not confirm the provider took a turn. */
function codexTurnAdmission(onNativeSession: (sessionId: string) => void, existingSessionId?: string): ProviderAdmission {
  let offset = 0;
  let sessionId = existingSessionId;
  let turnStarted = false;
  return {
    confirmed(stdout) {
      if (sessionId && turnStarted) return true;
      for (let end = stdout.indexOf("\n", offset); end >= 0; end = stdout.indexOf("\n", offset)) {
        const line = stdout.slice(offset, end);
        offset = end + 1;
        try {
          const event = JSON.parse(line);
          const id = event?.thread_id ?? event?.session_id;
          if (event?.type === "thread.started" && typeof id === "string" && /^[a-zA-Z0-9-]{1,128}$/.test(id)) {
            sessionId ??= id;
          } else if (event?.type === "turn.started") {
            turnStarted = true;
          }
          if (sessionId && turnStarted) return true;
        } catch { /* Non-JSON diagnostics do not confirm a turn. */ }
      }
      return false;
    },
    onConfirmed() {
      if (sessionId) {
        if (!existingSessionId) codexLogPathForSession(sessionId, Date.now());
        onNativeSession(sessionId);
      }
    },
  };
}
