/**
 * The Mesh the person chose for a chat, kept by provider and session id until the chat is long gone. Only ids, the
 * Mesh's id and a clock time are kept.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { writePrivateFile } from "../../config/access/write-private";
import { configDir } from "../../config/runtime/paths";

export type ChatMeshPin = { agent: string; sessionId: string; projectId: string; at: number };

/** Far more chats than a computer keeps; the oldest choice goes first. */
const MAX_PINS = 4_000;
const ID = /^[^\x00-\x1f\x7f]{1,128}$/;

export function chatMeshPinsPath(): string {
  return join(configDir(), "chat-meshes.json");
}

const keyOf = (agent: string, sessionId: string) => `${agent}\0${sessionId}`;

function validPin(value: unknown): ChatMeshPin | undefined {
  const item = value as Record<string, unknown> | null;
  if (!item || typeof item.agent !== "string" || !["claude", "codex", "cursor", "grok"].includes(item.agent)) return undefined;
  if (typeof item.sessionId !== "string" || !ID.test(item.sessionId)) return undefined;
  if (typeof item.projectId !== "string" || !ID.test(item.projectId)) return undefined;
  if (typeof item.at !== "number" || !Number.isFinite(item.at)) return undefined;
  return { agent: item.agent, sessionId: item.sessionId, projectId: item.projectId, at: item.at };
}

let cached: { path: string; stamp: string; pins: Map<string, ChatMeshPin> } | undefined;

function stampOf(path: string): string | undefined {
  try {
    const stat = statSync(path);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return undefined;
  }
}

/** Every choice, read again only when the file changed. */
function pins(): Map<string, ChatMeshPin> {
  const path = chatMeshPinsPath();
  const stamp = stampOf(path);
  if (!stamp) return new Map();
  if (cached?.path === path && cached.stamp === stamp) return cached.pins;
  const read = new Map<string, ChatMeshPin>();
  try {
    const stored = JSON.parse(readFileSync(path, "utf8")) as { pins?: unknown };
    for (const value of Array.isArray(stored.pins) ? stored.pins : []) {
      const pin = validPin(value);
      if (pin) read.set(keyOf(pin.agent, pin.sessionId), pin);
    }
  } catch {
    // A file that cannot be read holds no choice; the next one rewrites it.
  }
  cached = { path, stamp, pins: read };
  return read;
}

/** The Mesh the person put this chat in, if they did. */
export function chatMeshPin(agent: string, sessionId: string): string | undefined {
  return pins().get(keyOf(agent, sessionId))?.projectId;
}

/** Puts the chat in `projectId` from now on, replacing an earlier choice. */
export function pinChatMesh(agent: string, sessionId: string, projectId: string, now = Date.now()): void {
  const next = new Map(pins());
  next.delete(keyOf(agent, sessionId));
  next.set(keyOf(agent, sessionId), { agent, sessionId, projectId, at: now });
  const kept = [...next.values()].sort((left, right) => left.at - right.at).slice(-MAX_PINS);
  writePrivateFile(chatMeshPinsPath(), `${JSON.stringify({ pins: kept })}\n`);
  cached = undefined;
}
