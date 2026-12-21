import { createHash } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { ActivityEntry, SessionInfo } from "../../../../../packages/protocol/schema";
import { configDir, writePrivateFile } from "../../config";

const recordSchema = z.object({ version: z.literal(1), session: SessionInfo,
  turn: z.string().min(1).max(128), owner: z.number().int().positive(),
  live: ActivityEntry.optional(), lastSuccessfulTurnAt: z.number().int().positive().optional() });
export type ConversationRecord = z.infer<typeof recordSchema>;
export type RecordedProvider = "cursor" | "antigravity" | "kimi";
const directory = (provider: RecordedProvider) => join(configDir(), `${provider}-conversations`);
const key = (sessionId: string) => createHash("sha256").update(sessionId).digest("hex");
export const recordPath = (sessionId: string, provider: RecordedProvider = "cursor") => join(directory(provider), key(sessionId) + ".json");
export const archivePath = (sessionId: string, provider: RecordedProvider = "cursor") => join(directory(provider), key(sessionId) + ".jsonl");
const cache = new Map<string, { stamp: string; record: ConversationRecord }>();

export function readConversation(sessionId: string, provider: RecordedProvider = "cursor"): ConversationRecord | undefined {
  const path = recordPath(sessionId, provider);
  if (!existsSync(path)) return;
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) throw new Error("Invalid recorded conversation record");
  const stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
  let stored = cache.get(path);
  if (stored?.stamp !== stamp) {
    stored = { stamp, record: recordSchema.parse(JSON.parse(readFileSync(path, "utf8"))) };
    cache.set(path, stored);
    while (cache.size > 256) cache.delete(cache.keys().next().value!);
  }
  const record = structuredClone(stored.record);
  if (record.session.sessionId !== sessionId || record.session.agent !== provider) throw new Error("Recorded conversation identity mismatch");
  return record;
}

export function writeConversation(record: ConversationRecord, provider: RecordedProvider = "cursor"): void {
  writePrivateFile(recordPath(record.session.sessionId, provider), JSON.stringify(recordSchema.parse(record)) + "\n");
  cache.delete(recordPath(record.session.sessionId, provider));
}

export function appendConversationEntry(sessionId: string, entry: z.infer<typeof ActivityEntry>, provider: RecordedProvider = "cursor"): void {
  const path = archivePath(sessionId, provider);
  if (existsSync(path)) {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Invalid recorded conversation archive");
  }
  appendFileSync(path, JSON.stringify(ActivityEntry.parse(entry)) + "\n", { mode: 0o600 });
}

export function conversationSessions(provider: RecordedProvider = "cursor"): z.infer<typeof SessionInfo>[] {
  return conversationRecords(provider).map(record => record.session);
}

export function conversationRecords(provider: RecordedProvider): ConversationRecord[] {
  if (!existsSync(directory(provider))) return [];
  const paths = readdirSync(directory(provider)).filter(name => /^[a-f0-9]{64}\.json$/.test(name))
    .map(name => ({ path: join(directory(provider), name), stat: lstatSync(join(directory(provider), name)) }))
    .filter(item => item.stat.isFile() && !item.stat.isSymbolicLink() && item.stat.size <= 256 * 1024)
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs).slice(0, 128);
  return paths.flatMap(({ path, stat }) => {
    try {
      const stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
      const metadata = cache.get(path)?.stamp === stamp ? cache.get(path)!.record
        : recordSchema.parse(JSON.parse(readFileSync(path, "utf8")));
      if (recordPath(metadata.session.sessionId, provider) !== path || metadata.session.agent !== provider) return [];
      return [readConversation(metadata.session.sessionId, provider)!];
    } catch { return []; }
  });
}

export function sameConversationWorkspace(record: ConversationRecord, cwd: string): boolean {
  return resolve(record.session.cwd ?? "") === resolve(cwd);
}
