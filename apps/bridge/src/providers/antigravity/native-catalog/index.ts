import { closeSync, constants, fstatSync, openSync, readSync, readdirSync, realpathSync, statSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import type { SessionInfo } from "../../../../../../packages/protocol/schema";
import { conversationId } from "../events";

const surfaces = [
  { directory: "antigravity", label: "Antigravity App" },
  { directory: "antigravity-ide", label: "Antigravity IDE" },
] as const;
type Surface = typeof surfaces[number];

const maxTailBytes = 256 * 1024;
const maxNativeRows = 128;
const runningFreshMs = 5 * 60_000;
const observations = new Map<string, { revision: string; latest?: Step }>();

type Step = { at: number; running: boolean };
type Source = { id: string; title: string; path: string; stat: Stats };

function surfaceRoot(surface: Surface): string {
  const root = process.env.GRANTTAP_ANTIGRAVITY_ROOT ?? join(homedir(), ".gemini");
  return join(root, surface.directory, "brain");
}

function sourceFor(root: string, surface: Surface, id: string): Source | undefined {
  if (!conversationId.safeParse(id).success) return;
  try {
    const expected = join(root, id, ".system_generated", "logs", "transcript.jsonl");
    const path = realpathSync(expected);
    const location = relative(realpathSync(root), path);
    if (location !== join(id, ".system_generated", "logs", "transcript.jsonl")) return;
    const stat = statSync(path);
    if (stat.isFile() && stat.size) return { id, title: `${surface.label} · ${id.slice(0, 8)}`, path, stat };
  } catch { /* The provider can remove a conversation while discovery is in progress. */ }
}

function lastStep(source: Source): Step | undefined {
  const file = openSync(source.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.ino !== source.stat.ino || stat.dev !== source.stat.dev) return;
    const start = Math.max(0, stat.size - maxTailBytes);
    const buffer = Buffer.alloc(Math.min(stat.size, maxTailBytes));
    const count = readSync(file, buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8", 0, count).split("\n");
    if (start > 0) lines.shift();
    for (const line of lines.reverse()) {
      try {
        const record = JSON.parse(line);
        if (typeof record?.type !== "string" || !["RUNNING", "DONE", "ERROR", "CANCELED", "CANCELLED"].includes(record.status)) continue;
        const at = typeof record.created_at === "string" ? Date.parse(record.created_at) : Number.NaN;
        if (Number.isFinite(at) && at > 0) return { at, running: record.status === "RUNNING" };
      } catch { /* A provider write can leave the last line incomplete until the next scan. */ }
    }
  } finally { closeSync(file); }
}

function catalogRow(source: Source, now: number): SessionInfo {
  const { stat } = source;
  const revision = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  let observation = observations.get(source.path);
  if (observation?.revision !== revision) {
    let latest: Step | undefined;
    try { latest = lastStep(source); } catch { /* Use file metadata while a provider rewrites the log. */ }
    observation = { revision, latest };
  }
  observations.delete(source.path);
  observations.set(source.path, observation);
  if (observations.size > 2 * maxNativeRows) observations.delete(observations.keys().next().value!);
  const step = observation.latest;
  const lastActivityAt = Math.min(now, Math.max(step?.at ?? 0, stat.mtimeMs));
  const running = step?.running && step.at <= now && now - step.at < runningFreshMs;
  return { agent: "antigravity", sessionId: source.id, title: source.title,
    state: running ? "working" : "idle",
    startedAt: Math.min(lastActivityAt, stat.birthtimeMs || lastActivityAt), lastActivityAt,
    tokensSession: 0, tokensLastTurn: 0 };
}

export function nativeAntigravitySession(id: string): SessionInfo | undefined {
  if (!conversationId.safeParse(id).success) return;
  for (const surface of surfaces) {
    const source = sourceFor(surfaceRoot(surface), surface, id);
    if (source) return catalogRow(source, Date.now());
  }
}

export function nativeAntigravityCatalog(limit: number): SessionInfo[] {
  const now = Date.now();
  const sources = new Map<string, Source>();
  for (const surface of surfaces) {
    const root = surfaceRoot(surface);
    let names;
    try { names = readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const entry of names) {
      if (!entry.isDirectory() || sources.has(entry.name)) continue;
      const source = sourceFor(root, surface, entry.name);
      if (source) sources.set(entry.name, source);
    }
  }
  return [...sources.values()].sort((left, right) => right.stat.mtimeMs - left.stat.mtimeMs)
    .slice(0, maxNativeRows).map(source => catalogRow(source, now))
    .sort((left, right) => Number(right.state === "working") - Number(left.state === "working")
      || right.lastActivityAt - left.lastActivityAt).slice(0, limit);
}
