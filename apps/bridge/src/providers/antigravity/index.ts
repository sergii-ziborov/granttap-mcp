import { randomUUID } from "node:crypto";
import type { SessionInfo } from "../../../../../packages/protocol/schema";
import { beginRecordedTurn, conversationSessions, recordedConversationHistory, recordedConversationSession }
  from "../../sessions/recorded-conversations";
import { runProcess } from "../../reply/process";
import type { StagedAttachments } from "../../reply/payload/attachments";
import type { ReplyResult } from "../../reply";
import type { AgentAccount } from "../../agent-accounts/registry";
import { podAccountForChat, podRecipe } from "../../agent-pods";
import { antigravityBinary } from "./binary";
import { antigravityRefusal } from "./admission";
import { nativeAntigravityCatalog, nativeAntigravitySession } from "./native-catalog";
import { antigravityApprovalDenied, antigravityEvents, conversationId } from "./events";
export { antigravityBinary } from "./binary";
export { antigravityCatalogStatus } from "./catalog-status";

export function antigravityHistory(session: SessionInfo, cursor?: string) {
  return recordedConversationHistory("antigravity", session, cursor);
}

export function antigravitySession(id: string) {
  return recordedConversationSession("antigravity", id) ?? nativeAntigravitySession(id);
}

export function scanAntigravity(limit: number) {
  const managed = conversationSessions("antigravity").slice(0, limit)
    .flatMap(item => recordedConversationSession("antigravity", item.sessionId) ?? []);
  const managedIds = new Set(managed.map(session => session.sessionId));
  const observed = nativeAntigravityCatalog(limit).filter(session => !managedIds.has(session.sessionId));
  const sessions = observed.length ? [...managed, ...observed].sort((left, right) =>
    Number(right.state === "working") - Number(left.state === "working") || right.lastActivityAt - left.lastActivityAt)
    .slice(0, limit) : managed;
  return { sessions, tokensRecent: 0 };
}

type TurnInput = { text: string; cwd: string; timeoutMs: number; session?: SessionInfo;
  historyText?: string; attachments?: StagedAttachments;
  model?: string; effort?: string; permissionMode?: string; key?: string; onNativeSession?: (id: string) => void;
  /** A new chat's Antigravity pod account, chosen in New Task; a follow-up runs where its chat was recorded. */
  account?: AgentAccount;
  onAgentActivity?: (id: string) => void };

const STOPPED = "Google Antigravity stopped before completing this turn. Check the original conversation before retrying.";
const APPROVAL_REQUIRED = "Google Antigravity denied a tool action that required approval. Review it in Antigravity.";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

function antigravityArgs(input: TurnInput): string[] {
  // Keep native Ask actions in review mode. Headless Antigravity denies actions that need a live approval.
  const settings = JSON.stringify({ toolPermission: "request-review" });
  const mode = input.permissionMode === "acceptEdits" ? "accept-edits" : input.permissionMode;
  return ["--input-format", "stream-json", "--output-format", "stream-json", "--sandbox",
    "--disable-slash-commands", "--settings", settings,
    ...(input.attachments ? ["--add-dir", input.attachments.directory] : []),
    ...(mode === "auto" || mode === "accept-edits" || mode === "plan" ? ["--mode", mode] : []),
    // The person chose "Allow all actions" for this chat: nothing waits for a review nobody can give.
    ...(mode === "bypassPermissions" ? ["--dangerously-skip-permissions"] : []),
    ...(input.session ? ["--conversation", input.session.sessionId] : []),
    ...(input.model ? ["--model", input.model] : []),
    ...(input.effort && EFFORTS.includes(input.effort) ? ["--effort", input.effort] : [])];
}

/**
 * Use Google's local CLI, or an Antigravity pod's (`../../agent-pods`), and keep only visible evidence for
 * GrantTap-managed conversations, with the pod account each belongs to.
 */
export async function runAntigravity(input: TurnInput): Promise<ReplyResult> {
  if (input.session && !conversationId.safeParse(input.session.sessionId).success) {
    return { ok: false, error: "This Google Antigravity conversation has no valid native ID." };
  }
  if (input.session && !recordedConversationSession("antigravity", input.session.sessionId)
    && nativeAntigravitySession(input.session.sessionId)) {
    return { ok: false, error: "Open this conversation in Antigravity. GrantTap follows its activity without taking it over." };
  }
  const { account, refused: gone } = podAccountForChat("antigravity", input.account, input.session);
  if (gone) return { ok: false, error: gone };
  const command = account ? podRecipe("antigravity").binary : antigravityBinary();
  if (!command) return { ok: false, error: "Install Google Antigravity CLI on this computer before starting this task." };
  let refusal;
  try { refusal = antigravityRefusal(input.cwd, input.session?.sessionId); }
  catch { refusal = "GrantTap could not verify the workspace rules for Google Antigravity."; }
  if (refusal) return { ok: false, error: refusal };
  let id = input.session?.sessionId;
  let turn: ReturnType<typeof beginRecordedTurn> | undefined;
  let final: { status: string; response?: string; usage?: { total_tokens: number } } | undefined;
  let active = false;
  let approvalDenied = false;
  let answer = "";
  const toolSteps = new Set<number>();
  const turnKey = randomUUID();
  const onOutput = antigravityEvents(event => {
    const native = event.event === "result" ? event.result : event.step_update;
    if (id && id !== native.conversation_id) return;
    if (event.event === "result" && !turn && event.result.status !== "SUCCESS") return;
    if (!turn) {
      id = native.conversation_id;
      turn = beginRecordedTurn("antigravity", { sessionId: id, cwd: input.cwd,
        text: input.historyText ?? input.text, attachments: input.attachments?.names,
        session: input.session, model: input.model, account });
      input.onNativeSession?.(id);
    }
    let confirmsActivity = false;
    if (event.event === "result") {
      final = event.result;
      if (final.status === "SUCCESS") {
        answer = final.response ?? answer;
        confirmsActivity = true;
      }
    } else {
      const step = event.step_update;
      if (step.step_type === "tool" && step.state === "ERROR") {
        approvalDenied ||= antigravityApprovalDenied(step.tool_info);
      }
      confirmsActivity = step.step_type === "agent_response" || step.step_type === "tool";
      if (step.step_type === "agent_response" && step.text_delta) {
        answer = (answer + step.text_delta).slice(-64_000);
        turn.update(answer);
      }
      if (step.step_type === "tool" && step.tool_name && !toolSteps.has(step.step_index) && toolSteps.size < 256) {
        toolSteps.add(step.step_index);
        const name = /^[\w.-]+$/.test(step.tool_name) ? step.tool_name : "Tool";
        turn.entry({ id: `antigravity-tool:${turnKey}:${step.step_index}`,
          kind: "tool", toolName: name, text: name, createdAt: Date.now() });
      }
    }
    if (!active && confirmsActivity && id) { active = true; input.onAgentActivity?.(id); }
  });
  const stdin = JSON.stringify({ event: "user", message: { content: input.text } }) + "\n";
  const execution = await runProcess(command, antigravityArgs(input), input.cwd, input.timeoutMs,
    () => final?.status === "SUCCESS" && id && answer.trim()
      ? { ok: true, text: answer.trim().slice(-4_000), sessionId: id }
      : { ok: false, error: approvalDenied ? APPROVAL_REQUIRED : STOPPED },
    stdin, input.key ?? id, { onOutput, captureOutput: false, confirmed: () => active }, undefined, account);
  // A pod's refusal, a sign-in or a stop says why itself; any other failure of the run reads as agy's stop.
  const outcome = execution.ok || execution.refused || execution.error.startsWith("Sign-in required")
    || execution.error.startsWith("Stopped:") ? execution : { ...execution, error: approvalDenied ? APPROVAL_REQUIRED : STOPPED };
  if (turn) {
    try {
      if (outcome.ok) turn.update(answer);
      turn.finish(outcome.ok ? undefined : outcome.error, final?.usage?.total_tokens);
    } catch { /* A provider turn already admitted must not be sent again because its mirror failed. */ }
  }
  return outcome;
}
