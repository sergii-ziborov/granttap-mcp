import { execFile } from "node:child_process";
import { isIP } from "node:net";

/** Phase 2 adds "mapped" (NAT-PMP / PCP / UPnP-IGD router port mapping) between "ipv6" and "tailscale". */
export type CandidateKind = "lan" | "ipv6" | "tailscale" | "explicit";
export type EndpointCandidate = { url: string; kind: CandidateKind };
export type InterfaceAddress = { address: string; family: string | number; internal: boolean };
/** The shape of `os.networkInterfaces()`. */
export type InterfaceTable = Record<string, InterfaceAddress[] | undefined>;
export type CandidateInput = {
  interfaces: InterfaceTable;
  /** The TLS listener's port on every interface. */
  port: number;
  /** The address the person configured (today's direct mode), always kept as the last candidate. */
  explicit?: string;
  tailscaleName?: string | null;
};

export const MAX_CANDIDATES = 8;
const PER_KIND: Record<CandidateKind, number> = { lan: 3, ipv6: 2, tailscale: 2, explicit: 1 };
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

function ipv4Octets(address: string): number[] | null {
  if (isIP(address) !== 4) return null;
  return address.split(".").map(Number);
}

function ipv4Kind(address: string): CandidateKind | null {
  const octets = ipv4Octets(address);
  if (!octets) return null;
  const [a, b] = octets as [number, number];
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "lan";
  // 100.64.0.0/10 is Tailscale's address space on a computer (carrier-grade NAT space elsewhere).
  if (a === 100 && b >= 64 && b <= 127) return "tailscale";
  return null; // loopback, link-local 169.254/16, and public addresses are not offered in phase 1
}

/** Only global unicast (2000::/3); never link-local, unique-local (ULA), multicast or documentation space. */
function globalIPv6(address: string): string | null {
  const bare = address.split("%")[0]!.toLowerCase();
  if (isIP(bare) !== 6 || bare.startsWith("::") || bare.startsWith("2001:db8:")) return null;
  const first = Number.parseInt(bare.split(":")[0]!, 16);
  return (first & 0xe000) === 0x2000 ? bare : null;
}

function family(entry: InterfaceAddress): 4 | 6 | null {
  if (entry.family === "IPv4" || entry.family === 4) return 4;
  if (entry.family === "IPv6" || entry.family === 6) return 6;
  return null;
}

function explicitCandidate(value: string | undefined): EndpointCandidate | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "wss:" && !url.username && !url.password && !url.search && !url.hash
      ? { url: url.href.replace(/\/$/, ""), kind: "explicit" } : null;
  } catch { return null; }
}

/** Pure: the addresses a phone may try for this computer's TLS endpoint, bounded and in race order. */
export function gatherCandidates(input: CandidateInput): EndpointCandidate[] {
  const found: Record<CandidateKind, Set<string>> = { lan: new Set(), ipv6: new Set(), tailscale: new Set(), explicit: new Set() };
  for (const entries of Object.values(input.interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.internal) continue;
      if (family(entry) === 4) {
        const kind = ipv4Kind(entry.address);
        if (kind) found[kind].add(`wss://${entry.address}:${input.port}`);
      } else if (family(entry) === 6) {
        const address = globalIPv6(entry.address);
        if (address) found.ipv6.add(`wss://[${address}]:${input.port}`);
      }
    }
  }
  const name = typeof input.tailscaleName === "string" ? input.tailscaleName.toLowerCase() : "";
  const tailscale = [...found.tailscale].sort();
  if (HOSTNAME.test(name) && found.tailscale.size) tailscale.unshift(`wss://${name}:${input.port}`);
  const ordered: EndpointCandidate[] = [
    ...[...found.lan].sort().slice(0, PER_KIND.lan).map((url) => ({ url, kind: "lan" as const })),
    ...[...found.ipv6].sort().slice(0, PER_KIND.ipv6).map((url) => ({ url, kind: "ipv6" as const })),
    // Phase 2 seam: router-mapped public candidates go here, before Tailscale.
    ...tailscale.slice(0, PER_KIND.tailscale).map((url) => ({ url, kind: "tailscale" as const })),
  ];
  const explicit = explicitCandidate(input.explicit);
  const kept = ordered.slice(0, MAX_CANDIDATES - (explicit ? 1 : 0));
  return explicit && !kept.some((item) => item.url === explicit.url) ? [...kept, explicit] : kept;
}

export type CommandRunner = (file: string, args: string[]) => Promise<string>;
const runCommand: CommandRunner = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: 2_000, maxBuffer: 2_000_000, windowsHide: true },
    (error, stdout) => (error ? reject(error) : resolve(String(stdout))));
});
const TAILSCALE_BINARIES = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];

/** Optional and bounded (2 s, 2 MB): the MagicDNS name from `tailscale status --json`, or null. */
export async function tailscaleDnsName(run: CommandRunner = runCommand): Promise<string | null> {
  for (const binary of TAILSCALE_BINARIES) {
    let output: string;
    try { output = await run(binary, ["status", "--json"]); } catch { continue; }
    try {
      const name = (JSON.parse(output) as { Self?: { DNSName?: unknown } }).Self?.DNSName;
      if (typeof name !== "string") return null;
      const host = name.replace(/\.$/, "").toLowerCase();
      return HOSTNAME.test(host) ? host : null;
    } catch { return null; }
  }
  return null;
}
