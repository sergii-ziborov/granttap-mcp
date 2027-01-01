# Managed relay admission

The public GrantTap host provides authenticated address discovery. The socket
transport blocks that hostname before calling the legacy upgrade-header hook,
so a missing direct address generates no socket retries or account traffic.
Private sockets require no GrantTap admission ticket. Computer identity belongs
to the saved machine credential, independent of agent sessions or QR rooms.

`admittedRoomFetch` permits only signed address reads, publications and withdrawals
at `https://relay.granttap.com/endpoint`. It requires exactly one matching room,
a recipient digest and the owner's room credential. A Task, Mesh, resource or
push request targeting that host fails locally before acquiring a ticket or
contacting any server. This includes old destinations stored with writer grants.
It also permits the one quiet `GET /endpoint/calls` of a directly served computer
([calls](../device-network/calls/README.md)).
The phone and computer use separate sign-in and pairing flows. HTTP redirects
are disabled. Loopback and self-hosted transports continue to accept direct
traffic without sending GrantTap admission tickets.

Concurrent address reads and writes share a single account check. HTTP can use that lease for up to four minutes and renews it thirty
seconds before expiry (earlier in its lifetime for short leases). A change of account,
sign-in token, account service, source room or machine public key requires a new ticket.
The room credential is checked on every owner request. Failed checks pause HTTP admission
for five seconds, or thirty seconds on an account refusal. A relay 401 discards a ticket
at least thirty seconds old. A directory 403 does not trigger another account check.
Neither response replays the request.

Missing account links and unavailable admission endpoints fail closed. An HTTP
404 or 503 never becomes a free transport grant. Every answer is kept as this
computer's [account-link state](../account-link-state/README.md): 401 (and a 403
naming the computer revoked) is `revoked`, any other 403 is `seat_limit` or
`no_subscription`, no answer is `unreachable`. A refusal because of the account
throws `AccountAdmissionError` with that state and a sentence that says what
cures it, which is a QR scanned with GrantTap on the phone
([account pairing](../account-pairing/README.md)). Admission runs only for a
paired computer, so no sign-in and a sign-out both say to show a new pairing QR
(`granttap phone reconnect`, or Show a QR on the card), and, for a GrantTap app
with no QR sign-in yet, to run `granttap sign-in`; an automatic account (no
passkey) without a subscription says that scanning its QR with a phone signed in
to the person's account moves it there (that is also the state's reason). The
request goes to the account service that made the machine token
(`accountServiceOrigin()`, granttap.com unless `GRANTTAP_WEBSITE_ORIGIN` names
an https test site), so a test site's token is never judged by another service.
A computer without a sign-in still never gets a ticket. The relay
client reports it to its link watch and logs it once per ten minutes
(`[relay] admission refused: …`), and the monitor does not restart for it. Official TestFlight access is
issued by the account service from verified beta evidence. Commercial relay mode
also requires a valid signed lease independently of the client.
Expiry or refund stops hosted address discovery. Local provider approval remains available,
and history, pairing keys and pending decisions are retained.

Copyright (c) 2026 Sergii Ziborov. Licensed under the GrantTap Commercial Source License in the repository root.
