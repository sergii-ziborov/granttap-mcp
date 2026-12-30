# Relay socket lifecycle

Public entry point: `index.ts`. `RelayClient` uses this module for network health
and short managed admission leases. Admission refresh stays on the existing
socket and does not rotate task keys or reload transcript state. A failed lookup
cannot extend the server's signed expiry. Closing or replacing a socket cancels
only its own timers. An admission that fails before a socket exists (the
`upgradeHeaders` lookup throws: a signed-out or uncovered computer, an unreachable
account service) counts as a failure for the link watch, like a refused upgrade,
and is logged once per ten minutes per reason as `[relay] admission refused: …`.

Network health honors the configured pong deadline independently of ping cadence.
Pongs, relay pings and inbound frames prove transport liveness. Deadline checks
allow buffered I/O to run after a busy event loop; stopping or replacing a socket
removes its health listeners and cancels its deadline.

Reconnect pacing resets only after a non-policy connection lived at least 30
seconds. Short handshakes keep exponential backoff and jitter. WebSocket
`retry-after` reasons and HTTP `Retry-After` are lower bounds even when they
exceed the ordinary retry cap. Foreground polling cannot bypass a scheduled
retry. None of these waits delay a submission already persisted on the relay.
Every endpoint advertises its public-key digest before the upgrade, including
transient machine hooks, so a server can refuse a cooled identity before it
receives any ciphertext. This digest grants no permissions or decryption rights.

The real WebSocket integration is in `tests/core/managed-relay-renewal.test.ts`.
`RelayClient.onConnected` observes each actual socket opening, including recovery.
Consumers can immediately replace stale snapshots; notification failures cannot
interrupt the transport, and unsubscribing prevents later callbacks.

Licensed under the GrantTap Commercial Source License in the repository root.

Controller-addressed history uses the snapshot queue. Delivery receipts and
heartbeats use the control queue, so a history download cannot put them behind
its pending frames. An in-flight WebSocket frame is allowed to finish.

The socket and its queue belong to one RelayTransport connection. After 30
seconds without progress on a blocked write or a blocked ingress window, the
transport terminates that socket. The normal close path rejects pending writes.
Persistent clients reconnect with backoff, announce themselves and publish
current state. A one-shot client leaves retry decisions to its caller.
A persistent monitor can also request a fresh connection after local storage
recovers. Both paths keep the same pairing and message acceptance history.
