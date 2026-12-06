import { createHash } from "node:crypto";
import type { ActivityEntry, ChildThreadInfo, SessionInfo } from "../../../../../../../packages/protocol/schema";
import { safeParse, ts } from "../../../support/common";
import { classifyTool, estimateTokens, pushEntry as appendEntry, type PushEntryInput, toolDescription, toolSummary } from "../../../support/activity-helpers";
import { childEntryFields } from "../../../support/child-threads";
import { diffPreviewFromInput, sensitivePath, statsFromInput } from "../../../support/edit-stats";
import { redactSecrets } from "../../../telemetry/command-preview";
import { activityTelemetry, pendingCapabilityObservation, type CapabilityObservation, type PendingCapabilityTool } from "../../../telemetry";
import type { RecordedFileChange } from "../../../../transcript-history/changes";
import type { ToolCallDetail } from "../../../../transcript-history/tool-details";
import { codexQuestionText } from '../../../../codex-questions';
import { appendCodexOutcomeRow, noteCodexMessage } from '../outcome/rows';
import { isBrowserCompletionNotice } from '../assistant-text';

function codexToolInput(payload: any): unknown {
  const input = payload.arguments ?? payload.input ?? payload.action;
  if (typeof input !== "string") return input;
  try { return JSON.parse(input); } catch { return input; }
}

export function appendCodexActivity(input: {
  out: ActivityEntry[];
  seen: Set<string>;
  session: SessionInfo;
  lines: string[];
  observations: Map<string, CapabilityObservation>;
  child?: ChildThreadInfo;
  fullText?: boolean;
  changes?: Map<string, RecordedFileChange[]>;
  details?: Map<string, ToolCallDetail>;
}): void {
  const pushEntry = (entry: PushEntryInput) => {
    if ((entry.kind === "message" || entry.kind === "final") && isBrowserCompletionNotice(entry.text)) return;
    appendEntry({ ...entry, fullText: input.fullText });
  };
  const { out, seen, session, lines, observations, child, changes, details } = input;
  const sourceThreadId = child?.threadId ?? session.sessionId;
  const childFields = child ? childEntryFields(child) : {};
  lines.forEach((line, index) => {
    const d = safeParse(line);
    if (!d) return;
    const p = d.payload ?? {};
    const hash = createHash("sha256").update(line).digest("hex").slice(0, 16);
    const entryId = (at: number, block: number) => `${sourceThreadId}:${at}:${hash}:${block % 100}`;
    const createdAt = ts(d.timestamp) || session.lastActivityAt;
    if (d.type === "event_msg" && p.type === "item_completed" && p.item?.type === "FileChange") {
      const files = changes?.get(p.item.id);
      if (files?.length) out.push({ id: `${sourceThreadId}:${p.item.id}`, kind: "tool",
        text: `apply_patch: ${files.map((file) => file.path).join(", ")}`, createdAt,
        toolName: "apply_patch", outcome: "success", fileChanges: files, ...childFields });
      return;
    }
    if (appendCodexOutcomeRow({ out, seen, sessionId: session.sessionId, thread: sourceThreadId, row: d, createdAt,
      entryId, extras: childFields, fullText: input.fullText })) return;
    if (d.type === "event_msg" && p.type === "user_message") {
      pushEntry({ out: out, seen: seen, sessionId: session.sessionId, kind: "user", text: p.message ?? p.text, createdAt: createdAt, ordinal: index, extras: childFields, idOverride: entryId(createdAt, 0) });
      return;
    }
    if (d.type === "event_msg" && p.type === "agent_message") {
      pushEntry({ out: out, seen: seen, sessionId: session.sessionId,
        kind: p.phase === "final" || p.phase === "final_answer" ? "final" : "message",
        text: p.message ?? p.text, createdAt, ordinal: index, extras: childFields,
        idOverride: entryId(createdAt, 0) });
      noteCodexMessage(seen, sourceThreadId, p, p.message ?? p.text);
      return;
    }
    if (d.type !== "response_item") return;
    if (p.type === "message" && p.role === "user" && Array.isArray(p.content)) {
      p.content.forEach((block: any, blockIndex: number) => {
        if (block?.type === "input_text" || block?.type === "text") {
          const ordinal = index * 100 + blockIndex;
          pushEntry({ out: out, seen: seen, sessionId: session.sessionId, kind: "user", text: block.text, createdAt: createdAt, ordinal: ordinal, extras: childFields, idOverride: entryId(createdAt, ordinal) });
        } else if (block?.type === "input_image" && typeof block.image_url === "string") {
          const ordinal = blockIndex;
          out.push({ id: `${session.sessionId}:${createdAt}:${ordinal}`,
            kind: "user", text: "", createdAt,
            attachments: ["Image"], ...childFields });
        }
      });
    } else if (p.type === "message" && p.role === "assistant" && Array.isArray(p.content)) {
      appendAssistantMessage({ pushEntry, seen, sessionId: session.sessionId, thread: sourceThreadId, payload: p,
        index, createdAt, extras: childFields, entryId, out });
    } else if (["function_call", "custom_tool_call", "local_shell_call"].includes(p.type)) {
      const args = codexToolInput(p);
      const toolName = String(p.name ?? p.type);
      const callId = String(p.call_id ?? p.id ?? `${createdAt}:${index}`);
      const sourceId = `${sourceThreadId}:${callId}`;
      if (appendQuestionIfPresent(input, toolName, args, createdAt, sourceId)) return;
      const pending: PendingCapabilityTool = {
        sourceId,
        sessionId: session.sessionId,
        toolName,
        input: args,
        createdAt,
        cwd: session.cwd ?? undefined,
      };
      const observation =
        observations.get(sourceId) ?? pendingCapabilityObservation(pending);
      const classified = classifyTool(toolName, args);
      pushEntry({ out: out, seen: seen, sessionId: session.sessionId, kind: "tool", text: toolSummary(toolName, args), createdAt: createdAt, ordinal: index, extras: {
          ...childFields,
          ...classified,
          ...(details?.get(callId) ?? {}),
          ...(changes?.has(callId) ? { fileChanges: changes.get(callId) } : {}),
          ...(statsFromInput(toolName, args) ?? {}),
          ...(toolDescription(args) ? { summary: toolDescription(args) } : {}),
          ...(statsFromInput(toolName, args)
            && !sensitivePath((args as Record<string, unknown> | undefined)?.file_path ?? (args as Record<string, unknown> | undefined)?.path)
            ? { diffPreview: diffPreviewFromInput(toolName, args, redactSecrets) }
            : {}),
          ...(observation
            ? activityTelemetry(observation)
            : { estimatedContextTokens: estimateTokens(args) }),
        }, idOverride: sourceId });
    }
  });
}

/** An older-style assistant message, block by block; its id and text are noted for the newer rows. */
function appendAssistantMessage(input: { pushEntry: (entry: PushEntryInput) => void; out: ActivityEntry[];
  seen: Set<string>; sessionId: string; thread: string; payload: any; index: number; createdAt: number;
  extras: Record<string, unknown>; entryId: (at: number, block: number) => string }): void {
  const { payload: p, index, createdAt } = input;
  const texts: string[] = [];
  p.content.forEach((block: any, blockIndex: number) => {
    if (block?.type !== "output_text" && block?.type !== "text") return;
    const ordinal = index * 100 + blockIndex;
    input.pushEntry({ out: input.out, seen: input.seen, sessionId: input.sessionId,
      kind: p.channel === "final" || p.phase === "final_answer" || p.phase === "final" ? "final" : "message",
      text: block.text, createdAt, ordinal, extras: input.extras, idOverride: input.entryId(createdAt, ordinal) });
    if (typeof block.text === "string") texts.push(block.text);
  });
  noteCodexMessage(input.seen, input.thread, p, texts.join("\n"));
}

function appendQuestionIfPresent(input: Parameters<typeof appendCodexActivity>[0], toolName: string,
  args: unknown, createdAt: number, sourceId: string): boolean {
  const question = toolName === 'request_user_input_async' ? codexQuestionText(args) : undefined;
  if (!question) return false;
  appendEntry({ out: input.out, seen: input.seen, sessionId: input.session.sessionId,
    kind: 'message', text: question, createdAt, ordinal: 0, idOverride: sourceId,
    fullText: input.fullText, extras: input.child ? childEntryFields(input.child) : {} });
  return true;
}
