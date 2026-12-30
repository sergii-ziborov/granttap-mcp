# Encrypted outbound scheduling

Public entry point: `index.ts`. Preserves per-peer encrypted envelopes while
pacing a connection below the managed relay's 300-frame-per-second admission
limit. Explicit approval and configuration messages take priority over queued
replaceable snapshots. Encrypted results explicitly marked for wake delivery
also precede replaceable snapshots, including sealed transfer receipts. TCP write completion, bounded queued bytes, cancellation
on disconnect, and a fresh queue on reconnect prevent stale bursts from crossing
connection generations. No message content or keys are logged.

The queue holds at most 2,048 frames or 8 MB. A frame that would not fit first
takes the place of the oldest queued replaceable snapshots, which are rejected as
superseded; only a queue of controls refuses with "relay outbound queue is full".
A burst of catalog and Mesh refreshes for hundreds of short runs once filled the
queue and refused 103 Graph answers in a day; a Graph answer now also travels in
the control lane.
Every answer a phone waits on travels there too (`PHONE_ANSWERS`): a requested
picture, a chat's changes and commit result, a computer's phones and cache
(`device.manage.result`), files and schedules. A Mesh Task's result goes from
computer to computer over its own transport and is not listed. On a Mac whose
snapshot lane was dropping frames, the phones list and the Changes sheet waited
until the phone gave up. `tests/phone-answers.test.ts` reads every `*.result`
type from the protocol, so a new phone answer cannot be left in the snapshot lane.

An answer sealed for the one phone that asked (`sendToPeer`: a `device.manage` status, its key grant, a chat's
changes, a requested picture) goes in an answer lane ahead of broadcast controls, which include catalogs and
heartbeats (`directLane`). On the owner's Mac (MCP 0.8.219) catalogs for 17 phones filled the control lane and
the phone's "Refresh status" gave up after its fifteen seconds; `tests/active-phones/answer-lane.test.ts` holds
40 catalogs behind a slow relay and the status answer leaves 17th instead of 57th. Frames already handed to
the relay (at most 64 with an ingress window) still go first: no lane overtakes TCP.

## Who a broadcast reaches

A send without `peerPublicKey` is a broadcast, sealed once for each phone it reaches. It used to reach every
key the pairing accepts. Reinstalls, TestFlight builds and account sign-ins each leave a key behind. The
owner's pairing had 17, two of them in use, and the monitor uploaded 1.88 GB in 25 minutes. Queued load
reports were dropped as "superseded by newer traffic". A machine-side `RelayClient` given `peerPresence`
(every one built with `controllerRelayOptions` in `apps/bridge/src/pairing/controllers.ts`) now follows
`audience.ts`:

- Catalogs, heartbeats, approvals status, chat heads, Mesh, load, live maps, pictures and every other
  broadcast (`listening`) reach the first pairing as `machine.json` names it now, plus every phone heard from
  within 24 hours. "Heard" means `presence.json`, which the monitor and every MCP server write whenever a phone
  speaks, or this connection itself, which counts a phone at once, before any write (and when that write fails).
  24 hours because the phone app says `hello` on every socket it opens, and it opens one each time it returns
  to the foreground; a phone in use speaks many times a day. The pairing already calls a phone silent that
  long idle enough to give up its place.
- Approvals (`approval.*`) and anything sent with `wake`, such as questions, sign-in asks, notifications
  and handoff results (`reachable`), still reach every phone the pairing accepts. They are rare and small.
  A question sealed for no phone that could answer it blocks an agent until it times out, and the phone in
  someone's hand may be one last seen weeks ago. A task key grant takes its payload's reach.
- The relay's APNs wake (`wake` on the envelope) is kept only for an approval request, a question or a
  sign-in ask (`phoneWakeOptions`). Its alert reads "An agent is waiting for an authenticated decision" and
  names no request, so for a status line, a delay notice, a notification or a handoff result it opened
  nothing. Those keep `reachable` and the answer lane, and the phone reads them when GrantTap next opens.
- An answer to one phone (`peerPublicKey`) goes to that phone, however long it was away.
- Without `peerPresence` (phone-side clients, tests), or when it cannot be read, every authorized phone.
  The same holds when none of the phones it names is authorized.

A phone back after a day or more says `hello` on connect and is heard before its first request is handled,
so the answer to its `sessions.refresh` and the next catalog reach it. A phone joining the listening set makes
the connection hand its read state over again (`RetainedStateLedger.forget`). The relay holds no current
copy for that phone, so unchanged chat heads and Mesh snapshots go again, to every listening phone. A
controller connected for over a day without saying anything stops getting broadcasts until it next speaks.
Any request, a pull to refresh, or reopening the app brings it back at once.
`tests/active-phones/` measures ten publish rounds to the owner's 17 keys: 1,020 frames and 8,955,940 bytes
before, 120 frames and 1,053,640 bytes after.

Disconnect rejects the current write as well as queued frames. Catalog and
history publishers can retry on the next connection even if the previous
socket never calls its write-completion callback.

Supporting relays negotiate an ingress window and cumulative read receipts.
At most 64 frames then wait for relay reads, in addition to the existing pace.
Short TCP buffering or a slow relay cannot release several seconds of ordinary
traffic as one excessive burst. Controls retain queue priority and reconnecting
creates a new counter generation. Managed admission renewals use their separate
control lane. A read receipt proves no persistence, decryption or task delivery.

Tests live in `tests/`; they include an actual WebSocket server with the relay's
rate limit. A socket write is transport evidence, never an approval receipt.

GrantTap Commercial Source License; see the repository LICENSE.
# Controller delivery

Catalogs, liveness and shared conversation updates reach every authorized
controller that listens (see "Who a broadcast reaches"), including a phone receiving
passively since it last connected. A phone silent for a day loses no access: its local
replica stays, and its next `hello` brings the broadcasts back. Authenticated history, subscription and image requests
return their independent key grant and encrypted result only to the requesting
controller, with priority over queued periodic snapshots. Older callers without
a requester retain the complete authorized recipient set. Every explicit target
passes the pairing and controller authorization checks. Routing never deletes a
pairing or changes approval policy.

Answers a phone waits on (image chunks, a chat's changes, a commit's result)
retain their local scheduling priority through task encryption and precede
background transcript backfill. Queued behind a backed-up upload, a chat's
changes once arrived after the phone had stopped waiting, or were dropped as a
superseded snapshot without a word. The local `urgent` send
hint is never serialized into relay routing metadata and does not request APNs.
The image-priority test receives and decrypts both layers and verifies ordering
while preserving every background frame and the existing six-millisecond pace.

When the transport sets a deadline, a pending write and a queued frame waiting
for ingress credit each get a progress check. A completed write or usable credit
ends that wait. Empty queues can remain idle indefinitely. New work, invalid
receipts and WebSocket pongs cannot extend an existing wait. The deadline yields
one event loop turn to buffered I/O and belongs only to the current queue.
