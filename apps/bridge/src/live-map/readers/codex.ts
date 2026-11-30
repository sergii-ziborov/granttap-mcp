import { closeSync, openSync, readSync } from "node:fs";
import { codexContextReport } from "../../sessions/context-usage";
import { classifyCall, modelName } from "../classification/tools";
import { CallBook, failedStatus, parseRow, timeOf, type CallStatus, type Observation } from "./shared";

/** How far into a rollout its first `turn_context` is looked for, and how much is read at a time. */
const HEAD_LIMIT = 16 * 1024 * 1024, HEAD_CHUNK = 256 * 1024;
const TURN_CONTEXT = '"type":"turn_context"';
/** Found models are kept; a rollout with no `turn_context` yet is looked at again after a minute. */
const firstModels = new Map<string, { model?: string; at: number }>();
const MISS_RETRY_MS = 60_000;

/**
 * The model a rollout's first `turn_context` names. A Codex rollout of a few turns is already 5–6 MB (its
 * session_meta and world_state rows are megabytes), so the tail the live map reads holds no `turn_context`
 * and the map showed no model. Looked up once per rollout, without keeping its megabyte rows.
 */
export function codexFirstModel(path: string, now = Date.now()): string | undefined {
  const known = firstModels.get(path);
  if (known && (known.model || now - known.at < MISS_RETRY_MS)) return known.model;
  let found: string | undefined, fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const chunk = Buffer.alloc(HEAD_CHUNK);
    let carry = "";
    for (let offset = 0; offset < HEAD_LIMIT && found === undefined;) {
      const read = readSync(fd, chunk, 0, HEAD_CHUNK, offset);
      if (read <= 0) break;
      offset += read;
      const text = carry + chunk.subarray(0, read).toString("utf8");
      const at = text.indexOf(TURN_CONTEXT);
      if (at < 0) { carry = text.slice(-TURN_CONTEXT.length); continue; }
      // The row's own `model` comes before its next line; keep reading until that line is whole.
      const end = text.indexOf("\n", at);
      if (end < 0 && read === HEAD_CHUNK && text.length - at < HEAD_CHUNK) { carry = text.slice(text.lastIndexOf("\n", at) + 1); continue; }
      const row = parseRow(text.slice(text.lastIndexOf("\n", at) + 1, end < 0 ? undefined : end));
      found = modelName(row?.payload?.model) ?? modelName(/"model":"([^"]{1,64})"/.exec(text.slice(at, end < 0 ? undefined : end))?.[1]);
      break;
    }
  } catch { /* An unreadable rollout simply has no model to show. */ } finally {
    if (fd !== undefined) closeSync(fd);
  }
  firstModels.delete(path);
  firstModels.set(path, { model: found, at: now });
  while (firstModels.size > 32) firstModels.delete(firstModels.keys().next().value!);
  return found;
}

const CALLS = new Set(["function_call", "custom_tool_call", "local_shell_call"]);
const OUTPUTS = new Set(["function_call_output", "custom_tool_call_output"]);

/** `turn` counts the person's messages, so a turn's final message and its completion are one answer. */
type State = { book: CallBook; turn: number; model?: string; context?: Observation["context"] };

function inputOf(payload: any): unknown {
  const input = payload.arguments ?? payload.input ?? payload.action;
  if (typeof input !== "string") return input;
  try { return JSON.parse(input); } catch { return input; }
}

/** A tool's name as Codex records it; an MCP tool keeps its server, as `mcp__server__tool`. */
function toolName(payload: any): string {
  const name = String(payload.name ?? payload.type);
  const namespace = payload.namespace;
  return typeof namespace === "string" && /^mcp__[A-Za-z0-9_-]+$/.test(namespace) ? `${namespace}__${name}` : name;
}

/** How a call ended, read from its output for an exit code or a refusal and for nothing else. */
export function codexOutcome(output: unknown): CallStatus {
  let text = typeof output === "string" ? output : JSON.stringify(output ?? "") ?? "";
  try {
    const parsed = JSON.parse(text);
    const code = parsed?.metadata?.exit_code;
    if (typeof code === "number") return code === 0 ? "ok" : "error";
    if (typeof parsed?.output === "string") text = parsed.output;
  } catch { /* a plain-text output */ }
  const head = text.slice(0, 400);
  if (/rejected by (?:the )?user|approval (?:was )?denied|denied by|declined|blocked by/i.test(head)) return "blocked";
  const code = /(?:^|\n)\s*(?:Exit code|Process exited with code):?\s*(-?\d+)/i.exec(head);
  if (code) return code[1] === "0" ? "ok" : "error";
  return /^\s*(?:error|failed|aborted)\b/i.test(head) ? failedStatus(head) : "ok";
}

function readItem(payload: any, at: number, index: number, state: State): void {
  const { book } = state;
  if (CALLS.has(payload.type)) {
    const key = String(payload.call_id ?? payload.id ?? `${at}:${index}`);
    const { station, name } = classifyCall(toolName(payload), inputOf(payload));
    book.add({ key, station, name, startedAt: at, status: "run" });
    if (payload.type === "local_shell_call" && payload.status === "completed") book.end(key, at, "ok");
  } else if (OUTPUTS.has(payload.type)) {
    book.end(String(payload.call_id ?? payload.id ?? ""), at, codexOutcome(payload.output ?? payload.content));
  } else if (payload.type === "web_search_call") {
    const key = String(payload.id ?? `${at}:${index}`);
    book.add({ key, station: "web", name: "web search", startedAt: at, status: "run" });
    book.end(key, at, payload.status === "failed" ? "error" : "ok");
  } else if (payload.type === "reasoning") {
    book.mark(`step:${payload.id ?? `${at}:${index}`}`, "model", "model step", at, "step");
  } else if (payload.type === "message" && payload.role === "assistant"
    && (payload.phase === "final_answer" || payload.phase === "final" || payload.channel === "final")) {
    book.mark(`answer:${state.turn}`, "you", "answer", at, "answer");
  }
}

function readEvent(payload: any, at: number, index: number, state: State): void {
  const { book } = state;
  if (payload.type === "user_message") {
    state.turn += 1;
    book.mark(`message:${at}:${index}`, "you", "message", at, "message");
  } else if (payload.type === "task_complete" || payload.type === "turn_complete") {
    book.mark(`answer:${state.turn}`, "you", "answer", at, "answer");
  } else if (payload.type === "exec_command_end" && typeof payload.call_id === "string") {
    book.end(payload.call_id, at, typeof payload.exit_code === "number" && payload.exit_code !== 0 ? "error" : "ok");
  } else if (payload.type === "token_count") {
    const usage = codexContextReport(payload.info, at);
    if (usage) state.context = { usedTokens: usage.usedTokens, windowTokens: usage.windowTokens };
  } else if (payload.type === "context_compacted") {
    book.mark(`compact:${at}`, "model", "compaction", at, "compact");
  }
}

/** A Codex rollout's recent rows as calls and moments; its `token_count` reports the window. */
export function codexObservation(lines: string[]): Observation {
  const state: State = { book: new CallBook(), turn: 0 };
  lines.forEach((line, index) => {
    const row = parseRow(line);
    if (!row || typeof row !== "object") return;
    const at = timeOf(row.timestamp);
    if (!at) return;
    const payload = row.payload ?? {};
    if (row.type === "turn_context") {
      const model = modelName(payload.model);
      if (model && state.model && model !== state.model) {
        state.book.mark(`model:${at}`, "model", model, at, "model", { model });
      }
      if (model) state.model = model;
    } else if (row.type === "response_item") readItem(payload, at, index, state);
    else if (row.type === "event_msg") readEvent(payload, at, index, state);
    else if (row.type === "compacted") state.book.mark(`compact:${at}`, "model", "compaction", at, "compact");
  });
  return state.book.observation({ model: state.model, context: state.context });
}
