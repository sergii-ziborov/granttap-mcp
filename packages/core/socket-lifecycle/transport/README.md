# Socket destination

[RelayTransport](index.ts) connects only to a configured data endpoint. The
GrantTap directory is reserved for sign-in, pairing and address discovery.
A stale pairing or Mesh grant pointing a data socket at the directory fails
locally before account admission, connection backoff and monitor restart
tracking. A directory URL alongside a reachable private or loopback socket
does not affect that connection.

Run the [address checks](tests/direct-address.test.ts) and the
[loopback reconnect checks](../tests/reconnect.test.ts) together.

This runtime module is covered by the [GrantTap Commercial Source License](../../../../LICENSE).
