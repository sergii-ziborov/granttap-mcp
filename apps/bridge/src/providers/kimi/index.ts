import { randomUUID } from "node:crypto";
import type { SessionInfo } from "../../../../../packages/protocol/schema";
import { beginRecordedTurn, conversationSessions, recordedConversationHistory, recordedConversationSession }
  from "../../sessions/recorded-conversations";
import { loadRuntimeConfig, type RuntimeConfig } from "../../config";
import { unenforceableRulesRefusal } from "../../project-policy/headless-admission";
import { runProcess } from "../../reply/process";
import type { StagedAttachments } from "../../reply/payload/attachments";
import type { ReplyResult } from "../../reply";
import { listAgentAccounts, type AgentAccount } from "../../agent-accounts/registry";
import { podAccountFolder, podAccountForChat, podRecipe } from "../../agent-pods";
import { kimiBinary } from "./binary";
import { kimiEvents, kimiSessionId } from "./events";
import { newKimiSessionWatcher } from "./session-index";
export { kimiBinary, kimiHome } from "./binary";

export function kimiHistory(session: SessionInfo, cursor?: string) {
  return recordedConversationHistory("kimi", session, cursor);
}

export function kimiSession(id: string) {
  return recordedConversationSession("kimi", id);
}

export function scanKimi(limit: number) {
  const sessions = conversationSessions("kimi").slice(0, limit)
    .flatMap(item => recordedConversationSession("kimi", item.sessionId) ?? []);
  return { sessions, tokensRecent: 0 };
}

/**
 * Kept apart from the strict legacy preference object, as Antigravity's flag is. A Kimi Code pod counts: its
 * chats run in the pod, so New Task offers Kimi Code even where this computer has no `kimi` of its own.
 */
export function kimiAvailable(settings: RuntimeConfig["providerSettings"]): boolean {
  return settings.kimi !== false && (!!kimiBinary() || listAgentAccounts().some(account => account.agent === "kimi"));
}

type TurnInput = { text: string; cwd: string; timeoutMs: number; session?: SessionInfo;
  historyText?: string; attachments?: StagedAttachments; model?: string; key?: string;
  /** A new chat's Kimi Code pod account, chosen in New Task; a follow-up runs where its chat was recorded. */
  account?: AgentAccount;
  onNativeSession?: (id: string) => void; onAgentActivity?: (id: string) => void };

const STOPPED = "Kimi Code stopped before completing this turn. Check the conversation before retrying.";
const OCCUPIED = "Kimi Code is already working in this conversation on the computer. Send the message when it finishes.";

function kimiArgs(input: TurnInput): string[] {
  // Print mode runs every action without asking; Kimi Code's own deny rules still apply.
  return ["-p", "--stdin", "--output-format", "stream-json",
    ...(input.session ? ["-S", input.session.sessionId] : []),
    ...(input.model ? ["-m", input.model] : []),
    ...(input.attachments ? ["--add-dir", input.attachments.directory] : [])];
}

function refusal(input: TurnInput): string | undefined {
  if (input.session && !kimiSessionId.safeParse(input.session.sessionId).success) {
    return "This Kimi Code conversation has no valid native ID.";
  }
  if (input.session && !recordedConversationSession("kimi", input.session.sessionId)) {
    return "Open this conversation in Kimi Code. GrantTap continues the Kimi Code conversations it started.";
  }
  if (loadRuntimeConfig().providerSettings.kimi === false) return "Kimi Code is disabled in GrantTap Settings.";
  try { return unenforceableRulesRefusal(input.cwd, input.session?.sessionId, "Kimi Code"); }
  catch { return "GrantTap could not verify the workspace rules for Kimi Code."; }
}

/**
 * One turn of the user's own `kimi` in print mode, or of a Kimi Code pod's (`../../agent-pods`); GrantTap keeps
 * the visible part of chats it started, with the pod account each belongs to.
 */
export async function runKimi(input: TurnInput): Promise<ReplyResult> {
  const { account, refused: gone } = podAccountForChat("kimi", input.account, input.session);
  if (gone) return { ok: false, error: gone };
  const command = account ? podRecipe("kimi").binary : kimiBinary();
  if (!command) return { ok: false, error: "Install Kimi Code CLI on this computer before starting this task." };
  const refused = refusal(input);
  if (refused) return { ok: false, error: refused };
  let id = input.session?.sessionId;
  let turn: ReturnType<typeof beginRecordedTurn> | undefined;
  let answer = "", active = false, occupied = false, ended = false, tools = 0;
  const pendingTools: string[] = [];
  const turnKey = randomUUID();
  const toolEntry = (name: string) => turn?.entry({ id: `kimi-tool:${turnKey}:${tools++}`, kind: "tool",
    toolName: name, text: name, createdAt: Date.now() });
  const adopt = (native: string) => {
    if (turn) return;
    id = native;
    turn = beginRecordedTurn("kimi", { sessionId: native, cwd: input.cwd, text: input.historyText ?? input.text,
      attachments: input.attachments?.names, session: input.session, model: input.model, account });
    input.onNativeSession?.(native);
    for (const name of pendingTools.splice(0)) toolEntry(name);
    if (answer) turn.update(answer);
    if (active) input.onAgentActivity?.(native);
  };
  // A pod's Kimi Code writes its index in the account's folder, mounted at the same path on this computer.
  const watcher = input.session ? undefined
    : newKimiSessionWatcher(input.cwd, account ? { KIMI_CODE_HOME: podAccountFolder(account) } : process.env);
  const look = () => { const found = !turn && watcher?.(); if (found) adopt(found); };
  const poll = watcher ? setInterval(look, 500) : undefined;
  const onOutput = kimiEvents(event => {
    if (event.kind === "session") {
      ended = true;
      if (turn && id !== event.sessionId) {
        // Another session opened in this folder at the same moment was taken for this run's own.
        try { turn.finish("This turn belongs to another Kimi Code conversation."); } catch { /* Mirror only. */ }
        turn = undefined;
      }
      return adopt(event.sessionId);
    }
    if (event.kind === "error") { occupied ||= event.code === "session_occupied" || /occupied|in use/i.test(event.message ?? ""); return; }
    if (!active) { active = true; if (id && turn) input.onAgentActivity?.(id); }
    if (event.kind !== "message") return;
    if (event.text.trim()) { answer = event.text.slice(-64_000); turn?.update(answer); }
    for (const name of event.tools.slice(0, 256)) { if (turn) toolEntry(name); else pendingTools.push(name); }
    look();
  });
  try {
    const execution = await runProcess(command, kimiArgs(input), input.cwd, input.timeoutMs,
      () => ended && id && answer.trim() ? { ok: true, text: answer.trim().slice(-4_000), sessionId: id }
        : { ok: false, error: occupied ? OCCUPIED : STOPPED },
      input.text, input.key ?? id, { onOutput, captureOutput: false, confirmed: () => active || !!turn }, undefined, account);
    // A pod's refusal, a sign-in or a stop says why itself; any other failure of the run reads as Kimi Code's stop.
    const outcome = execution.ok || execution.refused || execution.error.startsWith("Sign-in required")
      || execution.error.startsWith("Stopped:") ? execution : { ...execution, error: occupied ? OCCUPIED : STOPPED };
    if (turn) {
      try { if (outcome.ok) turn.update(answer); turn.finish(outcome.ok ? undefined : outcome.error); }
      catch { /* A provider turn already admitted must not be sent again because its mirror failed. */ }
    }
    return outcome;
  } finally { if (poll) clearInterval(poll); }
}
