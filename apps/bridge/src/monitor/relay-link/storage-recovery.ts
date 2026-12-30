import { randomUUID } from "node:crypto";
import { closeSync, openSync, statfsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { storageFailure } from "../dropped-requests";

const PROBE_MS = 30_000;
const COOLDOWN_MS = 5 * 60_000;

/** The account's quota or the directory itself can still block writes after space is freed. */
function writable(directory: string): boolean {
  try {
    const { bavail, bsize } = statfsSync(directory);
    if (bavail * bsize < 64 * 1024 * 1024) return false;
    const path = join(directory, ".storage-check-" + randomUUID());
    const fd = openSync(path, "wx", 0o600);
    try { writeFileSync(fd, Buffer.alloc(4096)); }
    finally {
      try { closeSync(fd); } finally { unlinkSync(path); }
    }
    return true;
  } catch { return false; }
}

/** Refresh only the affected monitor link. A pending request is never replayed by this watch. */
export function watchStorage(client: { refreshConnection(): void }, directory: string) {
  let timer: NodeJS.Timeout | undefined;
  let earliest = 0;
  let closed = false;

  function check(): void {
    timer = undefined;
    if (closed) return;
    if (!writable(directory)) { schedule(); return; }
    earliest = Date.now() + COOLDOWN_MS;
    client.refreshConnection();
  }

  function schedule(): void {
    if (closed || timer) return;
    timer = setTimeout(check, Math.max(PROBE_MS, earliest - Date.now()));
    timer.unref?.();
  }

  function cancel(): void {
    clearTimeout(timer);
    timer = undefined;
  }

  return {
    failed: (error: unknown) => { if (storageFailure(error)) schedule(); },
    connected: cancel,
    close: () => { closed = true; cancel(); },
  };
}
