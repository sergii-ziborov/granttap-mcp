import type { SessionControl, SessionInfo } from "../../../../packages/protocol/schema";
import { setSessionPaused } from "../config";
import { compactChat, compactedText } from "../context-compaction";
import { deliverToSession, forceStopDeliveries, stopDeliveries, type ReplyResult } from "../reply";
import { scanSessionHistory, scanSessions } from "../sessions";
import { forgetUnconfirmedCodexDeliveries, interruptCodexDesktop } from '../codex-desktop';
import { codexChatHeldElsewhere } from '../codex-desktop/writer-lock';

const DELIVERY_TIMEOUT_MS = 240_000;

/**
 * Chats already asked to continue. A slow answer makes the phone's Resume look
 * ignored, so it is tapped again; the second tap must not queue a second
 * "continue" behind the first.
 */
const continuing = new Set<string>();
const restarting = new Set<string>();

/** What the agent is told when the person lifts the hold and asks it to go on. */
export const RESUME_PROMPT =
  "GrantTap: this chat was resumed in GrantTap. Continue the work you were doing before the pause; tool calls are allowed again.";

/** What the agent is told after the person force-restarted it from the phone. */
export const RESTART_PROMPT =
  "GrantTap: this chat was restarted from the phone because its run stopped responding. Check where the work stopped, then continue it.";

function sessionForControl(sessionId: string): SessionInfo | undefined {
  return scanSessions().sessions.find((item) => item.sessionId === sessionId)
    ?? scanSessionHistory().find((item) => item.sessionId === sessionId);
}

function codexSafetyStopped(session: SessionInfo | undefined): boolean {
  const stop = session?.agent === "codex" ? session.stopped : undefined;
  return stop?.reason === "misalignment_policy_violation" || stop?.reason === "cyber_policy"
    || stop?.message === "This request was blocked by our safety systems.";
}

/**
 * Pause or resume one chat.
 *
 * A pause is a hold on tool calls, enforced by the provider hooks on every call
 * the chat makes, plus a stop of any delivery already running for it. The
 * result goes back at once; the continuation a resume asks for runs in the
 * background, so a phone that tapped "resume" does not wait on a whole turn.
 */
export async function controlTaskSession(
  message: SessionControl,
  reply: (ok: boolean, text: string) => Promise<void>,
  afterContinue: () => void = () => {},
): Promise<void> {
  const sessionId = message.sessionId;
  if (message.action === "restart") {
    const session = sessionForControl(sessionId);
    if (codexSafetyStopped(session)) {
      afterContinue();
      return reply(false, "OpenAI's safety check stopped the last request. There is no running turn to restart.");
    }
    return restartTaskSession(message, session, reply, afterContinue);
  }
  try {
    setSessionPaused(sessionId, message.action === "pause");
  } catch (error) {
    return reply(false, error instanceof Error ? error.message : String(error));
  }
  if (message.action === "pause") {
    const stopped = stopDeliveries(sessionId);
    const desktop = await interruptCodexDesktop(sessionId);
    if (desktop?.ok) return reply(true,
      'Paused. Codex acknowledged the stop request. Every new tool call from this chat is refused until you resume.');
    return reply(true, stopped > 0
      ? `Paused. Stop requested for ${stopped} running turn${stopped === 1 ? "" : "s"}; process exit is not yet confirmed. Every new tool call from this chat is refused until you resume.`
      : "Paused: every tool call from this chat is refused until you resume.");
  }
  if (!message.continue) return reply(true, "Resumed: tool calls are allowed again.");
  const session = sessionForControl(sessionId);
  if (!session) {
    return reply(true, "Resumed. This chat is not on this computer any more, so nothing was asked to continue.");
  }
  if (codexSafetyStopped(session)) {
    afterContinue();
    return reply(true, "Local pause lifted. OpenAI's safety check blocked the last request, so it was not continued.");
  }
  if (continuing.has(sessionId)) {
    afterContinue();
    return reply(true, "Resumed. This chat was already asked to continue.");
  }
  continuing.add(sessionId);
  await reply(true, "Resumed and asked to continue.");
  void deliverToSession(session, RESUME_PROMPT, DELIVERY_TIMEOUT_MS, [], { ignorePause: true })
    .then((result) => {
      if (!result.ok) {
        process.stderr.write(`[monitor] resume of ${sessionId.slice(0, 8)} did not continue: ${result.error}\n`);
      }
    })
    .catch(() => {})
    .finally(() => { continuing.delete(sessionId); afterContinue(); });
}

/**
 * Force-restarts one chat: GrantTap's runs for it are stopped and killed when they ignore the stop for 5 seconds, a
 * Codex desktop turn is asked to stop, and the hand-offs Codex never confirmed are forgotten, so waiting and resent
 * messages go again. A paused chat stays paused. With `continue`, the agent is asked to go on.
 */
async function restartTaskSession(message: SessionControl, session: SessionInfo | undefined,
  reply: (ok: boolean, text: string) => Promise<void>, afterContinue: () => void): Promise<void> {
  const sessionId = message.sessionId;
  if (restarting.has(sessionId)) return reply(false, "A restart is already in progress for this chat.");
  if (message.continue && !session) return reply(false, "This chat is no longer on this computer.");
  restarting.add(sessionId);
  let continuingOnProvider = false;
  try {
    const { stopped, killed } = await forceStopDeliveries(sessionId);
    const desktop = session?.agent === "codex" ? await interruptCodexDesktop(sessionId) : undefined;
    if (desktop?.ok === false || (!desktop && session?.agent === "codex" && codexChatHeldElsewhere(sessionId, { idle: true }))) {
      return await reply(false, "The Codex app still owns this chat and did not confirm the stop. Stop the chat in Codex and try again.");
    }
    const forgotten = forgetUnconfirmedCodexDeliveries(sessionId);
    const parts = [stopped ? `${stopped} run${stopped === 1 ? "" : "s"} stopped${killed ? `, ${killed} of them killed` : ""}` : "no run was going",
      ...(desktop?.ok ? ["Codex stopped its turn"] : []),
      ...(forgotten ? [`${forgotten} unconfirmed message${forgotten === 1 ? "" : "s"} can be sent again`] : [])];
    if (!message.continue || !session) return await reply(true, `Restarted: ${parts.join("; ")}.`);
    let confirmStart: (result: ReplyResult) => void = () => {};
    const started = new Promise<ReplyResult>(resolve => { confirmStart = resolve; });
    const outcome = deliverToSession(session, RESTART_PROMPT, DELIVERY_TIMEOUT_MS, [], {
      onAgentActivity: () => confirmStart({ ok: true, text: "" }),
    }).catch((): ReplyResult => ({ ok: false, error: "" })).finally(afterContinue);
    continuingOnProvider = true;
    const result = await Promise.race([started, outcome]);
    await reply(result.ok, result.ok ? "The agent accepted a new turn in this chat." : restartFailure(result.error));
  } finally {
    restarting.delete(sessionId);
    if (!continuingOnProvider) afterContinue();
  }
}

function restartFailure(error: string): string {
  if (/out of disk space/i.test(error)) return "The agent could not start because the computer is out of disk space.";
  if (/already.*writer|has this chat open|desktop is not ready/i.test(error)) {
    return "The Codex app could not accept a new turn. Check this chat in Codex and try again.";
  }
  if (/did not respond within|has not confirmed/i.test(error)) return "The agent did not confirm a new turn. Check the chat before retrying.";
  if (/paused/i.test(error)) return "This chat is paused. Resume it to continue.";
  return "The agent could not start a new turn. Check the chat on the computer and try again.";
}

/**
 * Compacts one chat's context with its provider's own command, for the phone's Compact now and the
 * desktop. Claude Code's `/compact` and Codex's app-server compaction run only between turns
 * (`../context-compaction`); the provider's words come back when it refuses.
 */
export async function compactTaskSession(sessionId: string,
  resultMessage: (ok: boolean, text: string) => Promise<void>): Promise<void> {
  const session = sessionForControl(sessionId);
  if (!session) return resultMessage(false, "This task is no longer available on the computer.");
  const outcome = await compactChat(session, "phone");
  await resultMessage(outcome.ok, compactedText(session, outcome));
}
