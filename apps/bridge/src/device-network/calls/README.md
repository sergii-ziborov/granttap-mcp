# Calls from another network

`listenForCalls` lets a paired device reach this computer from outside without a VPN, an open router port, or any
server in between. A home router refuses a connection that comes from outside, and passes one that both sides open
at the same moment from the ports they named.

1. This computer keeps one quiet request open to the address directory (`GET /endpoint/calls`). The server writes an
   empty line to it every 45 seconds.
2. The device asks the directory for its own outside address and port, and seals them for this computer together with
   the port this computer should use. That is a call: at most 2 KB, valid for half a minute, held nowhere.
3. Both connect at once. `dial.ts` hands the opened connection, unread, to this computer's own TLS listener, which
   checks the certificate pin's other half and the room credential as on a local network.

- `call.ts` accepts a call only from an approved controller of this pairing, only with Internet addresses and ports
  from 1024. A call can never make this computer connect inside a private network.
- `outside.ts` learns this computer's IPv4 address for the v2 record (`outside.v4`). It is offered only when the
  router keeps port numbers; `outside.v6` is the first global IPv6 address.
- After an ordinary end the line is opened again within two seconds; after failures it waits 15 seconds, doubling to
  ten minutes.

It does not work on every network: some company networks and some carriers renumber ports on both sides or refuse such
connections. An opened router port or an own relay remains for those.

Tests: `tests/`.

This runtime module is covered by the [GrantTap Commercial Source License](../../../../../LICENSE).
