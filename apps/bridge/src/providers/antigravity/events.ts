import { z } from "zod";

export const conversationId = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
const step = z.object({
  conversation_id: conversationId,
  step_type: z.string(),
  state: z.string(),
  step_index: z.number().int().nonnegative(),
  tool_name: z.string().max(160).optional(),
  tool_info: z.unknown().optional(),
  text_delta: z.string().optional(),
});
const result = z.object({
  conversation_id: conversationId,
  status: z.string(),
  response: z.string().optional(),
  usage: z.object({ total_tokens: z.number().int().nonnegative() }).optional(),
});
const event = z.discriminatedUnion("event", [
  z.object({ event: z.literal("step_update"), step_update: step }),
  z.object({ event: z.literal("result"), result }),
]);
export type AntigravityEvent = z.infer<typeof event>;

const toolError = z.object({ error: z.object({ message: z.string() }) });

export function antigravityApprovalDenied(value: unknown): boolean {
  const detail = toolError.safeParse(value);
  return detail.success && /permission check failed|user denied permission/i.test(detail.data.error.message);
}

/** Retain only a bounded partial NDJSON line. Raw provider diagnostics never leave the computer. */
export function antigravityEvents(receive: (event: AntigravityEvent) => void): (chunk: string) => void {
  let pending = "";
  let discarding = false;
  return chunk => {
    const lines = chunk.split("\n");
    const last = lines.pop() ?? "";
    for (const line of lines) {
      if (!discarding && pending.length + line.length <= 2_000_000) {
        let raw;
        try { raw = JSON.parse(pending + line); } catch { raw = undefined; }
        const parsed = event.safeParse(raw);
        if (parsed.success) receive(parsed.data);
      }
      pending = "";
      discarding = false;
    }
    if (!discarding && pending.length + last.length <= 2_000_000) pending += last;
    else { pending = ""; discarding = true; }
  };
}
