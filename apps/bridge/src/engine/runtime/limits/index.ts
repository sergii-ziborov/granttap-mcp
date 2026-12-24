import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { totalmem } from "node:os";

const GIB = 1_024 ** 3;
/** An Engine above this is started afresh: on a computer without free memory it fills the disk with swap instead. */
export const ENGINE_MEMORY_LIMIT = Math.min(6 * GIB, Math.max(2 * GIB, totalmem() / 4));
const MEASURE_MS = 5_000;

/** The Engine was still working when its caller stopped waiting. It has no way to be told, so it goes on. */
export class EngineDeadlineError extends Error {
  constructor() { super("engine request deadline exceeded"); }
}

/** The Engine went away in the middle of a request: it crashed, or it was over its memory limit. */
export class EngineLostError extends Error {
  constructor() { super("engine socket closed"); }
}

let restart: (() => Promise<unknown>) | undefined;
/** The process that owns the Engine says how to start it afresh. */
export function ownEngine(startAfresh: (() => Promise<unknown>) | undefined): void { restart = startAfresh; }

const unfinished = new WeakSet<object>();
/** This answer stands for an analysis the Engine could not finish: the same one again would not finish either. */
export function wasUnfinished(value: unknown): boolean {
  return typeof value === "object" && value !== null && unfinished.has(value);
}

/**
 * Remembers an analysis that was not finished, and ends one nobody waits for any more. Left alone, it kept its memory and a processor core while the next one
 * started beside it, and a repository that never fits its time gathered them until the computer ran out of both.
 */
export async function settleAnalysis<T extends object>(answer: T, error: unknown): Promise<T> {
  const abandoned = error instanceof EngineDeadlineError;
  if (abandoned || error instanceof EngineLostError) unfinished.add(answer);
  if (abandoned) await restart?.().catch(() => {});
  return answer;
}

/** Memory a process holds, swapped-out pages included; undefined where it cannot be read. */
export async function heldMemory(pid: number, platform: NodeJS.Platform = process.platform): Promise<number | undefined> {
  if (platform === "darwin") return parseTop(await output("/usr/bin/top", ["-l", "1", "-stats", "mem", "-pid", String(pid)]));
  if (platform === "linux") return parseStatus(await readFile(`/proc/${pid}/status`, "utf8").catch(() => ""));
  return undefined;
}

/** `ps` reports resident pages only: an Engine holding 69 GB showed 1.7 GB there. */
export function parseTop(text: string): number | undefined {
  const match = /^\s*(\d+)([BKMGT])[+-]?\s*$/m.exec(text.slice(text.lastIndexOf("MEM") + 3));
  return match ? Number(match[1]) * 1_024 ** "BKMGT".indexOf(match[2]!) : undefined;
}

export function parseStatus(text: string): number | undefined {
  const kilobytes = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(text)?.[1] ?? Number.NaN);
  const resident = kilobytes("VmRSS"), swapped = kilobytes("VmSwap");
  return Number.isNaN(resident) ? undefined : (resident + (Number.isNaN(swapped) ? 0 : swapped)) * 1_024;
}

function output(file: string, args: string[]): Promise<string> {
  return new Promise(resolve => {
    execFile(file, args, { timeout: MEASURE_MS, encoding: "utf8" }, (error, stdout) => resolve(error ? "" : stdout));
  });
}
