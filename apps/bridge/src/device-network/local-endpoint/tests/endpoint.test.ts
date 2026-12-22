import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startLocalEndpoint } from "../index";
import { readLocalEndpointStatus } from "../status";
import { loadEndpointIdentity } from "../certificate";
import type { TlsFrontOptions } from "../tls-front";
import type { InterfaceTable } from "../candidates";

const settings = { mode: "directLocal" as const, endpoint: "", port: 3201 };
const access = { room: "a1".repeat(16), credential: "c3".repeat(32) };
const lan: InterfaceTable = { en0: [{ address: "192.168.1.20", family: "IPv4", internal: false }] };

function harness(overrides: { relayFails?: boolean; hosts?: string[]; credential?: string; installed?: boolean } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "granttap-local-endpoint-"));
  const statusPath = join(directory, "local-endpoint.json");
  const identity = loadEndpointIdentity(directory);
  const relayPorts: number[] = [];
  let installs = 0, installed = overrides.installed ?? true;
  const fronts: TlsFrontOptions[] = [];
  let closed = 0, tailscaleCalls = 0, clock = 1_000;
  let table: InterfaceTable = lan;
  const logs: string[] = [];
  const endpoint = startLocalEndpoint(settings, { room: access.room, credential: overrides.credential ?? access.credential }, {
    statusPath, identity: () => identity, log: (line) => logs.push(line), now: () => clock,
    relay: { installed: () => installed, install: async () => { installs += 1; installed = true; },
      start: async (port) => { relayPorts.push(port); if (overrides.relayFails) throw new Error("Install the own relay first"); } },
    front: async (options) => {
      fronts.push(options);
      if (overrides.hosts && !overrides.hosts.includes(options.host)) {
        throw Object.assign(new Error("unsupported"), { code: "EAFNOSUPPORT" });
      }
      return { port: options.port, close: async () => { closed += 1; } };
    },
    interfaces: () => table,
    tailscale: async () => { tailscaleCalls += 1; return "mac.tail1.ts.net"; },
  });
  return { endpoint, identity, statusPath, relayPorts, installs: () => installs, fronts, logs, closed: () => closed,
    tailscaleCalls: () => tailscaleCalls, setTable: (next: InterfaceTable) => { table = next; },
    advance: (ms: number) => { clock += ms; } };
}

test("the local endpoint starts the relay on loopback, fronts it on every interface and reports its addresses", async () => {
  const run = harness();
  await run.endpoint.ready;
  assert.deepEqual(run.relayPorts, [3202]);
  assert.equal(run.fronts.length, 1);
  assert.deepEqual({ ...run.fronts[0], key: "", cert: "" }, { key: "", cert: "", port: 3201, targetPort: 3202, host: "::",
    access });
  assert.equal(run.fronts[0]!.key, run.identity.key);
  const first = await run.endpoint.announcement();
  assert.deepEqual(first, { tlsSha256: run.identity.tlsSha256, candidates: [{ url: "wss://192.168.1.20:3201", kind: "lan" }] });
  assert.equal(run.tailscaleCalls(), 0, "no Tailscale address, no Tailscale command");
  const status = readLocalEndpointStatus(settings, run.statusPath);
  assert.equal(status.listening, true);
  assert.equal(status.tlsSha256, run.identity.tlsSha256);
  assert.deepEqual(status.candidates, first!.candidates);
  assert.equal(readFileSync(run.statusPath, "utf8").includes("PRIVATE KEY"), false);
  assert.equal(run.logs.join("\n").includes("PRIVATE KEY"), false);

  run.setTable({ ...lan, utun3: [{ address: "100.88.1.2", family: "IPv4", internal: false }] });
  const second = await run.endpoint.announcement();
  assert.deepEqual(second!.candidates.map((item) => item.url),
    ["wss://192.168.1.20:3201", "wss://mac.tail1.ts.net:3201", "wss://100.88.1.2:3201"]);
  await run.endpoint.announcement();
  assert.equal(run.tailscaleCalls(), 1, "the MagicDNS name is cached");
  run.advance(5 * 60_000);
  await run.endpoint.announcement();
  assert.equal(run.tailscaleCalls(), 2);
  assert.equal(readLocalEndpointStatus(settings, run.statusPath).candidates.length, 3);

  await run.endpoint.stop();
  assert.equal(run.closed(), 1);
  assert.equal(await run.endpoint.announcement(), null);
  assert.equal(readLocalEndpointStatus(settings, run.statusPath).listening, false);
});

test("a computer without IPv6 listens on IPv4, and a relay that cannot start is reported without listening", async () => {
  const ipv4 = harness({ hosts: ["0.0.0.0"] });
  await ipv4.endpoint.ready;
  assert.deepEqual(ipv4.fronts.map((item) => item.host), ["::", "0.0.0.0"]);
  assert.notEqual(await ipv4.endpoint.announcement(), null);
  await ipv4.endpoint.stop();

  const broken = harness({ relayFails: true });
  await broken.endpoint.ready;
  assert.equal(broken.fronts.length, 0);
  assert.equal(await broken.endpoint.announcement(), null);
  const status = readLocalEndpointStatus(settings, broken.statusPath);
  assert.equal(status.listening, false);
  assert.equal(status.error, "Install the own relay first");
  assert.equal(status.tlsSha256, broken.identity.tlsSha256);
  await broken.endpoint.stop();

  const unauthenticated = harness({ credential: "" });
  await unauthenticated.endpoint.ready;
  assert.deepEqual(unauthenticated.relayPorts, [], "no relay and no listener without the room credential");
  assert.equal(unauthenticated.fronts.length, 0);
  assert.equal(await unauthenticated.endpoint.announcement(), null);
  assert.match(readLocalEndpointStatus(settings, unauthenticated.statusPath).error ?? "", /room credential/);
  await unauthenticated.endpoint.stop();
});

test("status reads not listening for another mode, another port or a monitor that is gone", async () => {
  const run = harness();
  await run.endpoint.ready;
  await run.endpoint.announcement();
  assert.equal(readLocalEndpointStatus({ ...settings, mode: "managed" }, run.statusPath).listening, false);
  assert.equal(readLocalEndpointStatus({ ...settings, port: 4000 }, run.statusPath).listening, false);
  const gone = readLocalEndpointStatus(settings, run.statusPath, () => false);
  assert.deepEqual({ ...gone, tlsSha256: null }, { enabled: true, listening: false, port: 3201, relayPort: 3202,
    tlsSha256: null, candidates: [] });
  assert.equal(gone.tlsSha256, run.identity.tlsSha256, "the saved certificate's fingerprint");
  const empty = join(mkdtempSync(join(tmpdir(), "granttap-local-endpoint-none-")), "local-endpoint.json");
  assert.deepEqual(readLocalEndpointStatus(settings, empty), { enabled: true, listening: false, port: 3201,
    relayPort: 3202, tlsSha256: null, candidates: [] });
  await run.endpoint.stop();
});

test("the local endpoint installs the pinned relay on first use and only then starts it", async () => {
  const run = harness({ installed: false });
  await run.endpoint.ready;
  assert.equal(run.installs(), 1);
  assert.deepEqual(run.relayPorts, [3202]);
  await run.endpoint.stop();
});
