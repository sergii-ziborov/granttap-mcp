import assert from "node:assert/strict";
import test from "node:test";
import { gatherCandidates, MAX_CANDIDATES, tailscaleDnsName } from "../candidates";

const v4 = (address: string, internal = false) => ({ address, family: "IPv4", internal });
const v6 = (address: string, internal = false) => ({ address, family: "IPv6", internal });

test("candidates keep private LAN, global IPv6, Tailscale and the explicit endpoint in race order", () => {
  const interfaces = {
    lo0: [v4("127.0.0.1", true), v6("::1", true), v6("fe80::1", true)],
    en0: [v4("192.168.1.20"), v6("fe80::1c35:bde5:3dc2:1c3f"), v6("2a02:8084:4:1::20"),
      v6("fd12:3456:789a::1"), v4("169.254.10.2")],
    en1: [v4("10.0.0.7"), { address: "172.16.4.2", family: 4, internal: false }],
    utun4: [v4("100.101.102.103"), v6("fd7a:115c:a1e0::1")],
    bridge0: [v4("8.8.8.8"), v4("172.32.0.1"), v6("2001:db8::5"), v6("ff02::1")],
  };
  assert.deepEqual(gatherCandidates({ interfaces, port: 3201, explicit: "wss://mac.example",
    tailscaleName: "mac.tail1234.ts.net" }), [
    { url: "wss://10.0.0.7:3201", kind: "lan" },
    { url: "wss://172.16.4.2:3201", kind: "lan" },
    { url: "wss://192.168.1.20:3201", kind: "lan" },
    { url: "wss://[2a02:8084:4:1::20]:3201", kind: "ipv6" },
    { url: "wss://mac.tail1234.ts.net:3201", kind: "tailscale" },
    { url: "wss://100.101.102.103:3201", kind: "tailscale" },
    { url: "wss://mac.example", kind: "explicit" },
  ]);
});

test("candidates are bounded per kind and in total, deduplicated, and always keep the explicit endpoint", () => {
  const many = Array.from({ length: 20 }, (_, index) => v4(`192.168.0.${index + 1}`));
  const ipv6 = Array.from({ length: 10 }, (_, index) => v6(`2a02::${index + 1}`));
  const tailscale = [v4("100.64.0.1"), v4("100.127.255.254"), v4("100.100.1.1")];
  const result = gatherCandidates({ interfaces: { en0: [...many, ...many], en1: ipv6, utun: tailscale },
    port: 443, explicit: "wss://mac.example:8443/relay", tailscaleName: "bad name!" });
  assert.equal(result.length, MAX_CANDIDATES);
  assert.equal(new Set(result.map((item) => item.url)).size, result.length);
  assert.equal(result.filter((item) => item.kind === "lan").length, 3);
  assert.equal(result.filter((item) => item.kind === "ipv6").length, 2);
  assert.equal(result.filter((item) => item.kind === "tailscale").length, 2);
  assert.deepEqual(result.at(-1), { url: "wss://mac.example:8443/relay", kind: "explicit" });
  assert.equal(result.some((item) => item.url.includes("bad")), false);
  assert.deepEqual(gatherCandidates({ interfaces: {}, port: 3201 }), []);
  assert.deepEqual(gatherCandidates({ interfaces: { en0: undefined }, port: 3201, explicit: "" }), []);
});

test("candidates refuse addresses outside their ranges and a malformed explicit endpoint", () => {
  const interfaces = { en0: [v4("100.63.255.255"), v4("100.128.0.1"), v4("172.15.0.1"), v4("192.169.0.1"),
    v4("11.0.0.1"), v6("::"), v6("fe80::2%en0"), v6("fc00::1"), v6("3fff:ffff::1"), v6("4000::1")] };
  assert.deepEqual(gatherCandidates({ interfaces, port: 3201, explicit: "http://insecure.example" }), [
    { url: "wss://[3fff:ffff::1]:3201", kind: "ipv6" },
  ]);
});

test("Tailscale MagicDNS name is optional, bounded and validated", async () => {
  const status = (name: unknown) => JSON.stringify({ Self: { DNSName: name } });
  const calls: string[][] = [];
  assert.equal(await tailscaleDnsName(async (file, args) => { calls.push([file, ...args]);
    return status("Mac.Tail1234.ts.net."); }), "mac.tail1234.ts.net");
  assert.deepEqual(calls[0]!.slice(1), ["status", "--json"]);
  assert.equal(await tailscaleDnsName(async () => status("")), null);
  assert.equal(await tailscaleDnsName(async () => status("bad name.ts.net")), null);
  assert.equal(await tailscaleDnsName(async () => status(42)), null);
  assert.equal(await tailscaleDnsName(async () => "not json"), null);
  assert.equal(await tailscaleDnsName(async () => { throw new Error("not installed"); }), null);
});
