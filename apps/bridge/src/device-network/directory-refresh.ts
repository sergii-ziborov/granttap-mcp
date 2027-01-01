import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PeerConfig } from "../../../../packages/core/relay-client";
import { StoreLockError, withStoreLock } from "../../../../packages/core/store-file-lock";
import { configDir } from "../config/runtime/paths";
import { writePrivateFile } from "../config/access/write-private";

const ACTIVE_REFRESH_MS = 5 * 60_000;
const AWAY_REFRESH_MS = 8 * 60_000;
const IN_FLIGHT_MS = 120_000;
const HINT_TTL_MS = 60_000;
type Hint = { id: string; at: number; audience: string };
type Stamp = { at: number; key: string; failures: number; pending?: string; hint?: Hint };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function stampAt(path: string): Stamp | undefined {
  try {
    const row = JSON.parse(readFileSync(path, "utf8")) as Stamp;
    if (Number.isSafeInteger(row.at) && typeof row.key === "string"
      && Number.isSafeInteger(row.failures) && row.failures >= 0 && row.failures <= 5) return row;
  } catch { /* First announcement or damaged cache. */ }
  return undefined;
}

function due(row: Stamp | undefined, key: string, now: number, away: boolean): boolean {
  if (!row) return true;
  const age = now - row.at;
  if (age < -IN_FLIGHT_MS) return true; // Clock reset.
  if (row.pending) return age >= IN_FLIGHT_MS;
  if (row.failures) return age >= Math.min(ACTIVE_REFRESH_MS, 30_000 * 2 ** (row.failures - 1));
  return row.key !== key || age >= (away ? AWAY_REFRESH_MS : ACTIVE_REFRESH_MS);
}

/**
 * Multiple MCP processes can publish the same computer's address. Reserve the next PUT batch under a
 * short file lock, then release the lock before network I/O. A late completion cannot replace a newer one.
 * Only digests, timestamps, random identifiers and failure counts are written.
 */
export function directoryRefresh(config: PeerConfig, notify: () => void) {
  const scope = digest([config.room, config.myPublicKey, config.directoryUrl]);
  const path = join(configDir(), "directory-refresh-" + scope + ".json");
  let seen = stampAt(path)?.hint?.id;
  let memory: Stamp | undefined;
  let localOnly = false;

  function update(change: (current: Stamp | undefined) => Stamp | undefined): Stamp | undefined {
    if (!localOnly) {
      try {
        return withStoreLock(path, () => {
          const next = change(stampAt(path));
          if (next) writePrivateFile(path, JSON.stringify(next));
          return next;
        }, { waitMs: 100 });
      } catch (error) {
        if (error instanceof StoreLockError && !error.cause) return undefined;
        localOnly = true; // A read-only cache still gets per-process pacing.
      }
    }
    const next = change(memory);
    if (next) memory = next;
    return next;
  }

  function receive(hint: Hint | undefined, audience: string, now: number) {
    if (!hint || hint.id === seen || hint.audience !== audience || typeof hint.id !== "string") return;
    seen = hint.id;
    if (now >= hint.at && now - hint.at <= HINT_TTL_MS) notify();
  }

  return async (now: number, announcement: unknown, away: boolean,
    publish: (requested: () => void) => Promise<void>): Promise<boolean> => {
    const audience = digest([config.relayUrl, config.peerPublicKey, [...(config.extraPeerPublicKeys ?? [])].sort()]);
    const key = digest([audience, announcement]);
    const row = localOnly ? memory : stampAt(path);
    receive(row?.hint, audience, now);
    if (!due(row, key, now, away)) return false;
    const pending = randomUUID();
    const claim = update(current => due(current, key, now, away)
      ? { key, at: now, pending, failures: current?.failures ?? 0, hint: current?.hint } : undefined);
    if (!claim) return false;
    let success = false;
    let hint = claim.hint;
    try {
      await publish(() => {
        hint = { id: pending, at: now, audience };
        receive(hint, audience, now);
      });
      success = true;
    } catch { /* Retry on a later tick, including after a process restart. */ }
    const result = { key, at: now, hint, failures: success ? 0 : Math.min(5, claim.failures + 1) };
    memory = result;
    update(current => current?.pending === pending ? result : undefined);
    return success;
  };
}
