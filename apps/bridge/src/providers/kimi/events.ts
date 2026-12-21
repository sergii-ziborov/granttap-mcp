import { z } from "zod";

/** Kimi Code names a session `session_<uuid>`. */
export const kimiSessionId = z.string().regex(/^session_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);

const toolCall = z.object({ function: z.object({ name: z.string().max(160) }) });
const assistant = z.object({ role: z.literal("assistant"), content: z.string().nullish(),
  tool_calls: z.array(toolCall).max(256).nullish() });
const tool = z.object({ role: z.literal("tool") });
const meta = z.object({ role: z.literal("meta"), type: z.string().max(80), session_id: kimiSessionId.optional() });
const failure = z.object({ type: z.literal("error"), code: z.string().max(80).optional(), message: z.string().max(2_000).optional() });
export type KimiEvent =
  | { kind: "message"; text: string; tools: string[] }
  | { kind: "tool" }
  | { kind: "session"; sessionId: string }
  | { kind: "error"; code?: string; message?: string };

function event(raw: unknown): KimiEvent | undefined {
  const said = assistant.safeParse(raw);
  if (said.success) {
    const tools = (said.data.tool_calls ?? []).map(call => /^[\w.-]+$/.test(call.function.name) ? call.function.name : "Tool");
    return { kind: "message", text: said.data.content ?? "", tools };
  }
  if (tool.safeParse(raw).success) return { kind: "tool" };
  const note = meta.safeParse(raw);
  if (note.success) {
    return note.data.type === "session.resume_hint" && note.data.session_id
      ? { kind: "session", sessionId: note.data.session_id } : undefined;
  }
  const error = failure.safeParse(raw);
  if (error.success) return { kind: "error", code: error.data.code, message: error.data.message };
}

/**
 * Kimi Code's `--output-format stream-json`: one whole message per line, the session's id last. A bounded partial line
 * is kept between chunks; anything else on stdout is ignored.
 */
export function kimiEvents(receive: (event: KimiEvent) => void): (chunk: string) => void {
  let pending = "";
  let discarding = false;
  return chunk => {
    const lines = chunk.split("\n");
    const last = lines.pop() ?? "";
    for (const text of lines) {
      if (!discarding && pending.length + text.length <= 2_000_000) {
        let raw;
        try { raw = JSON.parse(pending + text); } catch { raw = undefined; }
        const value = event(raw);
        if (value) receive(value);
      }
      pending = "";
      discarding = false;
    }
    if (!discarding && pending.length + last.length <= 2_000_000) pending += last;
    else { pending = ""; discarding = true; }
  };
}
