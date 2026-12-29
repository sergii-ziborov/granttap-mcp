import { execFileSync } from "node:child_process";
import { hostname } from "node:os";

type NameSources = {
  platform?: NodeJS.Platform;
  host?: string;
  override?: string;
  macName?: () => string;
};

function usableName(value: string | undefined): string | null {
  const name = value?.trim();
  return name && name.length <= 80 && !/[\x00-\x1f\x7f]/.test(name) ? name : null;
}

const MAC_NAME_MS = 5 * 60_000;
let knownMacName: { name: string; readAt: number } | undefined;

/** Asking takes a process the caller waits for, and every heartbeat and load report wants the name. */
function readMacName(): string {
  const now = Date.now();
  if (knownMacName && now >= knownMacName.readAt && now - knownMacName.readAt < MAC_NAME_MS) return knownMacName.name;
  const name = execFileSync("/usr/sbin/scutil", ["--get", "ComputerName"],
    { encoding: "utf8", timeout: 2_000, maxBuffer: 4_096 });
  knownMacName = { name, readAt: now };
  return name;
}

/** User-visible computer name; network hostname remains only a fallback. */
export function computerDisplayName(sources: NameSources = {}): string {
  const override = usableName(sources.override ?? process.env.GRANTTAP_COMPUTER_NAME);
  if (override) return override;
  if ((sources.platform ?? process.platform) === "darwin") {
    try {
      const name = usableName((sources.macName ?? readMacName)());
      if (name) return name;
    } catch { /* Computer Name may be unset; preserve the network fallback. */ }
  }
  return usableName(sources.host ?? hostname()) ?? "Computer";
}
