# Device network

Public entry points: `settings.ts` validates and persists the explicit managed,
direct, self-hosted or `directLocal` mode; `directory.ts` publishes short-lived
authenticated encrypted endpoint announcements for each approved controller;
`relay-address.ts` shows and changes the relay for `granttap relay` (it checks
`/health` before switching to an own one, and saves it as `selfHosted`);
`own-relay.ts` installs and runs one pinned `granttap-relay` revision on
loopback; `local-endpoint/` lets this computer serve that relay to phones
itself (TLS listener that admits only room-authenticated upgrades, certificate,
address candidates, status);
`calls/` connects this computer and a device on another network straight through
both routers.

Direct routing overlays the pairing address without replacing its room, keys,
Task IDs, or delivery IDs. The managed directory receives opaque ciphertext,
expiry and room/recipient routing identifiers. It does not proxy direct traffic.

## Modes

| `mode` | Monitor connects to | Phones learn the address from | `endpoint` |
| --- | --- | --- | --- |
| `managed` (default until the monitor starts) | nothing at GrantTap: its server carries no messages | becomes `directLocal`, see below | ignored |
| `direct` | `endpoint` | sealed v1 record | required, a reachable TLS endpoint the person provides |
| `selfHosted` | `endpoint` | the pairing (no directory) | required |
| `directLocal` | the own relay on `ws://127.0.0.1:<port + 1>` | sealed v2 record (v1 for older phones) | optional, added as the `explicit` candidate |

`directLocal` needs no supplied address. The installed (primary) monitor starts
the own relay on loopback at `port + 1` and a TLS listener on every interface at
`port` (default 3201), and announces the addresses it finds. It is enabled
through the desktop surface (`desktop.network_configure` with
`{ mode: "directLocal", port, endpoint? }`, which needs the own relay installed)
and read through `desktop.network_status` (`localEndpoint`). [`serve-directly.ts`](serve-directly.ts) moves the installed monitor of a computer
paired through GrantTap from `managed` to `directLocal` at its next start, on a free
port pair from 3201; an own relay and any other chosen mode stay as they are.
The public directory has no task socket. Details and limits: [`local-endpoint/README.md`](local-endpoint/README.md).

`direct` still does not create NAT forwarding; `directLocal` gathers LAN, global
IPv6 addresses but maps no router port yet (phase 2); other networks are reached
through `calls/`. Neither
promises background iPhone delivery. Self-hosted mode has no managed directory
announcement. Settings never contain pairing secret keys.

## Directory records

Each record is sealed (NaCl box, machine secret key to the controller's public
key) and `PUT` to `<directory>/endpoint?room=<room>&recipient=<id>` with the
room credential, a 10-minute expiry, and a body of at most 12 000 bytes.

- `granttap.direct-endpoint.v1 { relayUrl, room, expiresAt }` at
  `recipient = sha256hex("<controller key>:<machine key>")`. In `directLocal`
  its `relayUrl` is the explicit candidate, else the first candidate; it is
  left out when there is no candidate. Older phones verify it with the system
  trust store, so in practice only an explicit endpoint with a publicly trusted
  certificate works for them.
- `granttap.direct-endpoint.v2 { room, expiresAt, candidates: [{ url, kind }],
  tlsSha256 }` at `recipient = sha256hex("<controller key>:<machine key>:v2")`,
  only in `directLocal`. It sits beside v1 because the directory keeps one
  record per room and recipient. At most 8 `wss://` candidates of at most 512
  characters, in race order `lan`, `ipv6`, `explicit`. An optional
  `outside: { v4?, v6? }` tells a device that it can call ([`calls/`](calls/README.md)).
  `tlsSha256` is the lowercase hex SHA-256 of the certificate's DER bytes.

Only the process serving a local endpoint publishes it. Interface checks run
locally every ten seconds. A new address, certificate or controller set is
announced promptly. Unchanged records refresh after five minutes while a phone
is present and eight minutes while away. A local endpoint can publish two
records per controller against the directory's 32 records per room.

`directory-refresh.ts` coordinates the monitor and MCP publishers with a
short, private reservation. The file holds digests, timestamps, a random
request identifier and a failure count. It contains no addresses, credentials
or pairing keys. A stalled reservation expires after two minutes. A failed
batch waits 30, 60, 120, 240 and then 300 seconds between attempts, even
during network changes. If storage is read-only, pacing continues in memory
for each process.

A successful authenticated PUT to the hosted directory can carry
`X-GrantTap-Address-Lookup: 1`. The publisher passes one hint per batch to
PhoneWatch and shares it with running publishers for the same pairing. The
hint expires after a minute. A fresh process ignores pre-existing hints.
This only opens a bounded period of direct checks. A phone message is
required to resume live reports.

Behavior tests live in `tests/` and `local-endpoint/tests/`. The separately
installed relay follows its own license and customer terms.

This runtime module is covered by the [GrantTap Commercial Source License](../../../../LICENSE).
