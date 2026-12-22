# This computer's own endpoint (`directLocal`)

Phase 1 of the direct connection: phones reach this computer without GrantTap's
hosted relay. GrantTap's directory only stores the sealed address records.

- `index.ts`: `startDeviceNetwork(config, primary, log)` is the monitor's entry
  point. In `directLocal` the primary monitor calls `startLocalEndpoint`, which
  starts the own relay on `127.0.0.1:<port + 1>`, the TLS listener on every
  interface at `port` (`::`, or `0.0.0.0` without IPv6), and hands the
  publisher an announcement `{ candidates, tlsSha256 }`. The announcement is
  null while the endpoint does not listen, so nothing unreachable is announced.
- `tls-front.ts`: terminates TLS (1.2 or later, 10 s handshake limit) and passes
  only room-authenticated WebSocket upgrades, byte for byte, to the relay on
  loopback. The relay has no TLS of its own, still binds loopback only, and
  still checks the room credential itself. Bounds: 60 new connections per
  address per minute, 16 open per address, 128 open in all (also
  `maxConnections`), listen backlog 64, 120 s without traffic closes a socket
  (the relay pings live sockets every 30 s). Rate refusals happen before any
  TLS work. The relay sees every peer as loopback.
- `room-gate.ts`: before the relay is even dialled, the first request head
  (at most 8 KiB, within 10 s) must be `GET /` or `/ws` with exactly this
  computer's room, `Upgrade: websocket`, `Connection: upgrade` and
  `Authorization: Bearer <room credential>` (the pairing's `pushAuth`, compared
  by SHA-256 in constant time), with no body, folded or duplicate headers.
  Anything else gets `401` and is closed. So the relay's pairing mailboxes,
  directory, push registration and its pin-on-first-use of unknown rooms are
  unreachable from the network; only the monitor on loopback uses them. Without
  a valid room credential in the pairing the endpoint does not listen.
- `certificate.ts`: a self-signed ECDSA P-256 certificate (CN `GrantTap computer
  endpoint`, SAN `granttap.local`, serverAuth, not a CA, 825 days), built with
  Node's crypto alone, so no OpenSSL process is needed on any platform. Stored
  as `device-network/endpoint-tls-key.pem` and `endpoint-tls-cert.pem` in the
  config folder (0600 files, 0700 folder). It is reused, and replaced only when
  damaged, mismatched or within 30 days of expiry, which changes `tlsSha256`.
  The key is never logged or sent anywhere.
- `candidates.ts`: pure `gatherCandidates` from an `os.networkInterfaces()`
  table: private IPv4 (10/8, 172.16/12, 192.168/16; never link-local, loopback
  or public), global IPv6 (2000::/3; never link-local, ULA, multicast or
  documentation), Tailscale 100.64/10 plus its MagicDNS name, and the explicit
  endpoint from settings. At most 3 LAN, 2 IPv6, 2 Tailscale and 1 explicit
  (8 in all). The MagicDNS name comes from `tailscale status --json` (2 s,
  2 MB), run only when a Tailscale address exists and cached for 5 minutes.
  Router port mapping (NAT-PMP / PCP / UPnP-IGD) is phase 2: its candidates
  slot in before Tailscale as kind `mapped`.
- `status.ts`: the monitor writes `device-network/local-endpoint.json`
  (`pid, listening, port, relayPort, tlsSha256, candidates, error?, updatedAt`);
  `readLocalEndpointStatus(settings)` reports `listening` only while that
  monitor lives and serves the configured port. The desktop surface returns it
  as `localEndpoint`.

## How a phone verifies the endpoint

The phone opens the v2 record with its own key, then for each candidate opens a
`wss://` connection, ignores the hostname and the system trust store, and
accepts only a server certificate whose SHA-256 over its DER bytes, as 64
lowercase hex characters, equals `tlsSha256`. The room credential and the
end-to-end envelopes are unchanged.

Not verified yet: a real iPhone on the same network, Windows and Linux
listeners, and Tailscale's CLI output on a computer that runs it.

Behavior tests live in `tests/`.

This runtime module is covered by the [GrantTap Commercial Source License](../../../../../LICENSE).
