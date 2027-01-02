# Durable task receiver

Public entry: `index.ts`. `TaskDispatchInbox` preserves the complete authenticated
operation, inline images and controller identity before a relay claim. Private
files use restrictive permissions, checksums, fsync and an append-only phase
journal. A partial trailing journal write never erases the last complete state.

`worker/index.ts` waits for readiness, claims on the relay immediately before a
native submission and persists a unique attempt first. Duplicates cannot reset
the attempt. A successful native result is saved before its separate completion
request. After confirmed completion or cancellation, the receiver removes the
full operation and photos, keeping only a private, minimal idempotency receipt
until expiry plus seven days. Restarting after an ambiguous submission requires confirmation instead
of blindly replaying the prompt. Queued server cancellation wins over a stale
local offer. Scheduling does not imply that the controller phone is online.

The worker decides from what this computer already knows whether a job may start and asks the relay about
it (`GET /task-jobs/:id`) only when it is first seen, right before it starts, and otherwise every five minutes
(fifteen without a phone on the screen) to notice a cancellation or an expiry (`worker/relay-lookups`). The
relay's atomic claim still has the last word. Up to 0.8.258 every waiting job was asked about on each
two-second pass: a dozen waiting messages made about 470 requests a minute. A job that keeps failing on the relay,
or whose claim is refused, rests 4, 8, 16 and then 30 seconds between attempts.
The monitor makes at most three metadata reads at once. An HTTP 429 or 503 pauses the whole room's
reads for four seconds, including reads waiting for a slot and those triggered by repeated WebSocket
offers. Offers still wake the worker so it can notice changes to a waiting chat. Claims and result
writes use separate requests and the monitor never caches a receipt in this limiter.
A locally expired offer cannot start. After a relay cancellation, expiry or 404, a blocked
journal write is retried locally while the job remains pending. Repairing a torn journal
tail uses a writable file, avoiding truncation on a Windows append-only handle.
Regression cases are in `worker/relay-lookups/tests/relay-lookups.test.ts` and `worker/tests/arrival.test.ts`.

The first time a message reaches this computer, the phone gets a `delivery.arrival`,
so it can say the message is here and waiting its turn instead of still on the relay.
That is a type of its own: earlier apps read any other receipt status as a refusal.
A follow-up written before its chat existed (`user.message.continue`) gets one too. Up to 0.8.209
it did not, so the phone said "Saved on relay" even though the computer already held it.
The worker reports once to the sending controller when a message is waiting for
the original task or an idle Codex chat held by the desktop writer. The writer status carries a
`codex-writer` reason so the phone can show it directly on the original queued message. A confirmed failure or cancellation
of the original task ends that wait. An absent relay job is checked again after
the grace period for older sends.

Desktop queue actions and the first message after a move resolve the monitor's network
route before submission. Each native operation stores a digest of that endpoint's
origin in a separate file alongside the private intent. After a route switch, pending
uploads wait for their original endpoint and status and cancellation refuse to query
a different one. The per-room storage budget still includes these pending uploads.
Before route bindings, desktop and move jobs used the pairing address. Legacy monitor
continuations used the configured route and bind to the route active on first use after
the upgrade. Existing encrypted records and pairing data stay unchanged.

The native sender cancels an uploaded operation with DELETE directly, without
waiting for a metadata GET. A claim conflict is reconciled by a subsequent read.
An ambiguous upload is still reconciled using the same encrypted reservation;
neither a missing response nor a receiver claim admits a second operation.
Regression cases live in `sender/tests/cancellation.test.ts`.

Tests live in `tests/` and `worker/tests/` and use synthetic operations and private
temporary directories. This module does not grant provider or project access.

An authenticated `deliveryMode: immediate` is an explicit controller release.
It takes precedence over waiting follow-ups and skips the idle requirement only;
pause, an in-flight native submission and provider policy still win. A Claude chat this
monitor runs takes it in the middle of its turn ([`reply/open-run`](../reply/open-run/README.md)). Normal jobs
use a catalog observed within 60 seconds rather than rescanning all native logs
for every pending message on each receiver tick.

While a runtime update drains the monitor (`held`), the worker starts nothing new:
a job stays `staged` here and unclaimed on the relay, so the runtime that takes
over delivers it once. Refusals, cancellations and completions still go through. A
delivery counts as monitor work (`track`) from the moment it may start until its
handler returns, so the update never exits between a relay claim and the provider
taking the message. Regression case: `worker/tests/update-hold.test.ts`.

A chat its usage limit refused holds its queued phone messages (`limitHeld`,
[`limit-queue-hold`](../limit-queue-hold/README.md)): they stay staged here and queued on the relay until the
reset and the chat's own continuation, then go one at a time. A held job does not take its chat's turn, so the
continuation is not stuck behind an older message, and it is looked up on the relay only every ten minutes, so
a cancellation from the phone still retires it. Send now, new tasks and continuations are never held.
Regression cases: `../limit-queue-hold/tests/queue.test.ts`.

## Messages a phone leaves here directly

A phone that reaches this computer without a hosted relay has no relay queue to put a waiting message in, so it
used to keep the message itself and send it once it saw the chat idle: nothing ran while the phone was away, and
one lost answer held the rest. `direct/` takes such a message straight into this queue. It is an ordinary
`user.message` with `queue` (`place`, and `notBefore` when scheduled); computers that take it say
`taskQueueDirect: true` in `machine.heartbeat`.

- `direct/job.ts` makes the job. Its id is the message's own, so a message sent again is the same job, and its token
  is derived from that id: the mark of a job no relay holds. `direct/admission.ts` writes it to disk before the phone
  gets `delivery.arrival`, answers a repeat with what is known by now, and asks for files that did not come.
- `direct/outcomes.ts` stands in for the relay: this computer's journal admits the job, and its outcome is saved in
  the delivery ledger and sent as an ordinary `delivery.receipt`, so a phone that was away asks and hears the same.
- A refused direct job leaves the queue once the phone is told, and the chat's next message goes on. One scheduled
  for later does not hold the chat's turn.
- `task.queue.control` cancels a job that has not started or releases it (Send now), under the order's lock. The
  request on disk never changes: a release is a file beside it (`released.json`). Reorders and edits work as above.

Tests: `direct/tests/queue.test.ts`.

## Order of a chat's queued messages

The relay offers every queued job to this computer at once; `inbox.ts` keeps each one (`request.json` and
its `events.jsonl` phases) until it is finished. `worker/index.ts` starts, per chat, the first job still
waiting: one released with Send now, then the smallest place, then the job ID. A job's place is its
creation time unless the person moved it from the phone after it arrived here.

`task.queue.reorder` (`order/`, protocol in `packages/protocol/task-dispatch/reorder.ts`) names a chat's
jobs from that phone in the order the person wants. The jobs listed trade the places they held, so jobs
left out, and a message the phone moved before it reached this computer, keep their place among them.
`order/store.ts` keeps the places in one file beside the queue (`.queue-order.json`), replaced whole and
flushed under its lock, so the order outlives a monitor restart; an unreadable file means creation order.
A job that started, was released with Send now, or is not held here for that chat and phone refuses the
whole request (`started`, `missing`), and one that cannot be saved is refused as `unavailable`. The answer,
to the asking phone only, lists the chat's jobs as they now stand, each with its place and whether it
started, so the phone shows the computer's order. The worker records an attempt under the same lock and
only while the order it sorted by is still current: a reorder either finds the job started or comes
first, and then the job waits for the next pass. Computers that answer it say `taskQueueReorder: true` in
`machine.heartbeat`; older ones drop the unknown message and older phones never send it.
Regression cases: `order/tests/reorder.test.ts` and `order/tests/relay.test.ts`.

`task.queue.edit` (`order/edit.ts`, protocol in `packages/protocol/task-dispatch/edit.ts`) gives one such
job new text. Only the text changes: attachments, place, model and the rest stay. The relay keeps the job
as it was sent, so the new text lives in `.queue-texts.json` beside the order file, saved under the same
lock, and the edit moves the order's revision on; a runtime from before edits reads the order and ignores
the texts. The worker hands the agent the text of the reading it sorted by and records the start only while
that reading is current, so an edit either finds the job started or comes first, and the job goes on the
next pass with its new text. A started, released or foreign job is refused as for a reorder, text the job
cannot carry (none without attachments, over 32,000 characters) as `invalid`, and a save that fails as
`unavailable`. The answer carries the job as it is now held, with its text. Text equal to the job's own
removes the edit. Computers that take it say `taskQueueEdit: true`. Regression cases:
`order/tests/edit.test.ts` and `order/tests/relay.test.ts`.

## License

Licensed under the GrantTap Commercial Source License. See LICENSE and NOTICE.
# Busy native Grok turns

Manual release retains priority over queued follow-ups but preserves Grok's
native admission boundary. Both normal and manually released messages stay in
the durable inbox while the native execution is working or waiting for
permission. The worker checks that exact native execution before claiming the
job, refreshes its catalog while held, and starts automatically once it is idle.
This does not turn a temporary native busy state into a failed delivery or ask
the person to resend. It does not claim provider-native mid-turn Steer support.

## Messages still queued behind a delivery

When a message reaches its chat while more phone messages for that chat wait here, its prompt
carries one GrantTap line after the person's words (`queue-note.ts`), for example:

> GrantTap: 3 more messages from the phone are queued for this chat and arrive after this turn.
> Tests of what you change can run now; repository-wide checks, full test runs and publishing can
> wait for the last of them unless this message asks for those now.

`worker/queue-depth.ts` counts, when the prompt is written, the jobs staged or claimed for the same
chat; for a new task, the follow-ups written for it before its chat existed. It leaves out the
delivered job, this computer's own jobs such as a limit continuation, and messages held behind a
refusal. Every job the relay offers is staged here at once, whether its chat is free or not, so the
count covers what the relay has offered; a message scheduled more than five minutes ahead is counted
once it is offered. No line is added when nothing waits or the message is attachments alone. The
delivery's identity stays the person's text, so a retried Codex delivery is still the same one.
The transcript views remove the line (`visibleUserText`, Cursor's chat name), so the phone shows
the person's words.

Every delivery path carries the line. A message that reaches the computer directly rather than
through this queue (`monitor/message-delivery`) counts the jobs staged here for its chat, or for a
new task the follow-ups written for it (`queuedForMessage`), leaving out a queued copy of the same
message. Phone messages waiting in memory for a chat behind its running turn (`reply/in-flight.ts`,
`phoneMessagesWaiting`) are added on both paths, read when each prompt is written. A moved Task's
chat (`transfer-…`) gets the line after its whole opening prompt on the first turn, and after the
person's words on the next ones. `queuedPhoneMessages` reads the same count from another process without
writing; the chat's own MCP server reports it in `connection_status`, so an agent can look again
before a long run. Regression cases: `tests/queue-note.test.ts`, `worker/tests/queue-depth.test.ts`,
`../monitor/handlers/tests/queue-note.test.ts` and `../monitor/handlers/tests/queue-note-paths.test.ts`.

Relay queue errors are logged by `worker/failure-report.ts`. A dropped connection,
a timeout or a relay 5xx is retried after 2 to 30 seconds and is logged only
after 30 seconds of continuing failures; storage faults are logged at once. Both
are limited to one line a minute and never include a prompt.
