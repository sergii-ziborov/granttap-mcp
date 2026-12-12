import { homedir } from "node:os";
import type { ProviderAccountUsage } from "../../../../packages/protocol/schema";
import { antigravityBinary } from "../providers/antigravity/binary";
import { execFileTool } from "../tools/launch";

type UsageWindow = ProviderAccountUsage["windows"][number];

const WINDOWS: Record<string, [UsageWindow["id"], number]> = { "5h": ["primary", 300], weekly: ["secondary", 10_080] };

function windowsOf(buckets: unknown, now: number): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const bucket of Array.isArray(buckets) ? buckets.slice(0, 4) : []) {
    const shape = typeof bucket?.window === "string" ? WINDOWS[bucket.window] : undefined;
    const remaining = bucket?.remaining_fraction;
    if (!shape || typeof remaining !== "number" || !(remaining >= 0 && remaining <= 1)) continue;
    if (windows.some(window => window.id === shape[0])) continue;
    const reset = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : NaN;
    // An unused limit has no reset yet: it is full until its first request opens a window.
    const resetsAt = reset > now ? reset : remaining === 1 ? now + shape[1] * 60_000 : NaN;
    if (!(resetsAt > now)) continue;
    windows.push({ id: shape[0], usedPercent: Math.round((1 - remaining) * 1_000) / 10, windowMinutes: shape[1], resetsAt });
  }
  return windows;
}

/**
 * `agy usage --json` groups models that share a 5-hour and a weekly limit. The Gemini group is
 * Antigravity's own; every other group, such as Claude and GPT models, is reported under its name.
 * Only shares and reset times cross the wire.
 */
export function projectAntigravityUsage(output: string, now = Date.now()): ProviderAccountUsage[] {
  let groups: unknown;
  try { groups = JSON.parse(output)?.command?.data?.groups; } catch { return []; }
  if (!Array.isArray(groups)) return [];
  const reports = new Map<string, ProviderAccountUsage>();
  for (const group of groups.slice(0, 8)) {
    const name = typeof group?.name === "string" ? group.name.trim().slice(0, 40) : "";
    const slug = name.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
    const windows = windowsOf(group?.buckets, now);
    if (!slug || !windows.length) continue;
    const report: ProviderAccountUsage = /^gemini\b/i.test(name)
      ? { provider: "antigravity", limitId: "antigravity", observedAt: now, windows }
      : { provider: "antigravity", limitId: `antigravity:model:${slug}`, label: name, observedAt: now, windows };
    if (!reports.has(report.limitId)) reports.set(report.limitId, report);
  }
  return [...reports.values()].slice(0, 4);
}

function readUsage(binary: string): Promise<string> {
  return new Promise(resolve => execFileTool(binary, ["usage", "--json"],
    { cwd: homedir(), timeout: 10_000, maxBuffer: 128_000, windowsHide: true },
    (error, stdout) => resolve(error ? "" : stdout)));
}

let report: ProviderAccountUsage[] = [];
let checkedAt = 0;
let pending = false;
let scope = "";

/** A native read of the signed-in CLI beside the catalog, at most every two minutes; never a turn. */
export function cachedAntigravityUsage(env = process.env, read = readUsage, clock = Date.now): ProviderAccountUsage[] {
  const binary = antigravityBinary(env);
  if (!binary) return [];
  if (binary !== scope) { scope = binary; report = []; checkedAt = 0; }
  if (!pending && clock() - checkedAt > 120_000) {
    checkedAt = clock();
    pending = true;
    void read(binary).then(output => { if (scope === binary) report = projectAntigravityUsage(output, clock()); })
      .catch(() => {}).finally(() => { pending = false; });
  }
  return report.filter(item => clock() - item.observedAt <= 10 * 60_000);
}
