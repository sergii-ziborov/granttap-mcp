import { createHash } from "node:crypto";
import { BlockList, isIP } from "node:net";
import { open } from "../../../../../packages/core/crypto";

/** What a device seals for this computer before both connect at once: where it will connect from, and to. */
export type Call = {
  /** The device's outside addresses, `address` and the port its router gave it. */
  from: { address: string; port: number }[];
  /** The port this computer connects from, chosen by the device. */
  port: number;
  /** This computer's IPv6 address the device connects to, when it uses one. */
  to?: string;
};
export type SealedCall = { recipient: string; nonce: string; box: string; expiresAt: number };

const SCHEMA = "granttap.call.v1";
/** The device seals for half a minute; the rest allows for clocks that differ. */
const MAX_LIFE_MS = 120_000;

const unroutable = new BlockList();
for (const [network, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) unroutable.addSubnet(network, bits, "ipv4");

/** Only addresses on the Internet: a call can never make this computer connect inside a private network. */
export function outsideAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 45) return false;
  if (isIP(value) === 4) return !unroutable.check(value, "ipv4");
  if (isIP(value) !== 6 || value.includes("%")) return false;
  const first = Number.parseInt(value.split(":")[0]!, 16);
  return (first & 0xe000) === 0x2000 && !/^2001:0?db8:/i.test(value) && !/^2002:/.test(value);
}

const port = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1_024 && (value as number) <= 65_535;

export function callRecipient(controllerPublicKey: string, machinePublicKey: string): string {
  return createHash("sha256").update(`${controllerPublicKey}:${machinePublicKey}:call`).digest("hex");
}

/** The call, when one of this computer's approved controllers sealed it just now for this pairing. */
export function openCall(sealed: SealedCall, pairing: { room: string; myPublicKey: string; mySecretKey: string },
  controllers: string[], now = Date.now()): Call | null {
  const peer = controllers.find(key => callRecipient(key, pairing.myPublicKey) === sealed.recipient);
  if (!peer) return null;
  let value: Record<string, unknown> | null;
  try { value = open(sealed.nonce, sealed.box, peer, pairing.mySecretKey) as Record<string, unknown> | null; } catch { return null; }
  if (!value || value.schema !== SCHEMA || value.room !== pairing.room || value.expiresAt !== sealed.expiresAt) return null;
  const expiresAt = value.expiresAt as number;
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + MAX_LIFE_MS) return null;
  const from = Array.isArray(value.from) ? value.from.slice(0, 4)
    .filter(item => outsideAddress(item?.address) && port(item?.port))
    .map(item => ({ address: item.address as string, port: item.port as number })) : [];
  if (!from.length || !port(value.port)) return null;
  return { from, port: value.port, ...(outsideAddress(value.to) && isIP(value.to) === 6 ? { to: value.to } : {}) };
}
