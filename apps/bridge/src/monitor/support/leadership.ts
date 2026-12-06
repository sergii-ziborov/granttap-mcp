/**
 * One publisher per computer.
 *
 * Catalog scans are expensive, so only the monitor holding `monitor.lock`
 * publishes. The lock used to name its owner by process id alone, and a process
 * id is not a durable identity: once the recorded number was recycled by an
 * unrelated long-lived process, `acquire()` refused forever, `publish()` returned
 * in silence, and the phone kept showing the computer online with no sessions
 * and no load — for as long as that stranger stayed alive.
 *
 * The lock is therefore a lease. The leader rewrites it on every publish, and a
 * lease nobody has renewed within the TTL is reclaimed no matter which process
 * now answers to that id. A refusal is reported, because a silent publisher that
 * looks online is the hardest possible failure to notice.
 */
import { randomUUID } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { configDir } from "../../config";

// Three publish ticks. The leader rewrites the lease on every publish, so a
// lease this old was left by a publisher that is gone. Five minutes of it
// meant five minutes of a silent phone.
export const LEADERSHIP_TTL_MS = 90_000;
const REPORT_INTERVAL_MS = 10 * 60_000;
const INSTALLED = "installed-";

export type MonitorLeadership = { acquire: () => boolean; release: () => void };

/** The dedicated Windows scheduler runs the internal monitor without a service environment. */
export function isPrimaryRuntimeMonitor(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" || process.env.GRANTTAP_MONITOR_PRIMARY === "1";
}

function tryAcquireLock(input: {
  path: string;
  token: string;
  primary: boolean;
  read: () => string | undefined;
  write: () => void;
  expired: () => boolean;
  ownerIsPrimary: () => boolean;
  reportRefusal: () => void;
  getLeader: () => boolean;
  setLeader: (value: boolean) => void;
}): boolean {
  const { path, token, primary, read, write, expired, ownerIsPrimary, reportRefusal } = input;
  if (input.getLeader() && read() === token) {
    // A renewal the disk refuses still leaves this token in the lease, and the
    // phone needs this computer's sessions most while its disk is full.
    try {
      write();
    } catch {
      // The lease ages out normally if the disk stays full.
    }
    return true;
  }
  input.setLeader(false);
  try {
    mkdirSync(configDir(), { recursive: true });
  } catch {
    return false;
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(path, "wx", 0o600);
      try {
        writeFileSync(fd, token);
      } finally {
        closeSync(fd);
      }
      input.setLeader(true);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
      if (primary && !ownerIsPrimary()) {
        try {
          unlinkSync(path);
        } catch {
          return false;
        }
        continue;
      }
      if (!expired()) {
        reportRefusal();
        return false;
      }
      try {
        unlinkSync(path);
      } catch {
        return false;
      }
    }
  }
  return false;
}

/**
 * Only the installed monitor process may claim to be primary. The flag lives in
 * its environment, and every chat it starts inherits that environment; an MCP
 * server inside such a chat that trusted the variable would take the lease
 * from the real monitor, publish only from its own corner, and leave the phone
 * without the other chats' progress.
 */
export function monitorLeadership(
  now: () => number = Date.now,
  report: (message: string) => void = (message) => process.stderr.write(message),
  connected: () => boolean = () => true,
  primary = false,
): MonitorLeadership {
  const path = join(configDir(), "monitor.lock");
  // Chats started by an older monitor inherited its primary flag and still run
  // that release, so ":primary" alone no longer proves the installed monitor.
  // The marker sits mid-token: older releases keep reading the suffix and so
  // never take the lease from the installed monitor.
  const token = `${process.pid}:${primary ? INSTALLED : ""}${randomUUID()}:${primary ? "primary" : "peer"}`;
  let leader = false;
  let reportedAt = 0;

  const read = (): string | undefined => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  };

  const write = (): void => {
    writeFileSync(path, token, { mode: 0o600 });
  };

  /** A monitor that is gone cannot renew; its successor need not wait out the lease. */
  const holderGone = (): boolean => {
    const holder = Number(read()?.split(":", 1)[0]);
    if (!Number.isSafeInteger(holder) || holder < 1) return false;
    try {
      process.kill(holder, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
  };

  /** A lease nobody renewed is free, whatever process now owns that id. */
  const expired = (): boolean => {
    if (holderGone()) return true;
    try {
      return now() - statSync(path).mtimeMs > LEADERSHIP_TTL_MS;
    } catch {
      return true;
    }
  };

  const ownerIsPrimary = (): boolean => {
    const owner = read()?.trim() ?? "";
    return owner.endsWith(":primary") && owner.includes(`:${INSTALLED}`);
  };

  const reportRefusal = (): void => {
    if (now() - reportedAt < REPORT_INTERVAL_MS) return;
    reportedAt = now();
    const holder = read()?.split(":", 1)[0] ?? "unknown";
    report(
      `[monitor] ${path} is held by pid ${holder}; this process publishes nothing `
      + "until that lease expires or is removed\n",
    );
  };

  const acquire = (): boolean => {
    if (!connected()) { release(); return false; }
    return tryAcquireLock({
      path, token, primary, read, write, expired, ownerIsPrimary, reportRefusal,
      getLeader: () => leader,
      setLeader: (value) => { leader = value; },
    });
  };

  const release = (): void => {
    if (!leader || read() !== token) return;
    try {
      unlinkSync(path);
    } catch {
      // A successor may already have reclaimed an expired lease.
    }
    leader = false;
  };

  acquire();
  return { acquire, release };
}
