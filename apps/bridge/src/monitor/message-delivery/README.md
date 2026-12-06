# Phone message delivery

Public entry: `index.ts`. The handler owns the durable delivery lease and receipt
sequence for non-correlated phone messages. Validation happens before the first
processing receipt, and duplicate validated messages never start another run.
Terminal responses remain correlated to the original message id.
Before a new task starts, temporary resource errors in the delivery lease or
launch reservation are retried with backoff for up to 30 minutes. A partial
ledger write leaves previous receipts intact. While a launch is unvalidated,
a duplicate cannot consume the relay's copy of the task.

`acceptance.ts` decides when a phone message counts as delivered: when the agent
has taken it, not when its whole turn ends. Tests live in `tests/acceptance.test.ts`.
`lateRunsSettling` stays true until the answer of such a run has been sent, so a
runtime update cannot replace the monitor between the provider exiting and its
answer reaching the phone. A run a newer monitor can take over
(`reply/survival`) is the exception while it runs: its answer is then sent by
whichever monitor holds it when it ends. `late-results.ts` sends a delivery's
outcome the same way from either monitor, from plain data kept with the run.

Integration tests: `tests/delivery/processing-receipt.test.ts`; attachment rejection
coverage: `tests/attachment/attachment-uploads.test.ts`. See the monitor README.

This module uses the repository GrantTap Commercial Source License.

Replies and receipts target the requesting controller. A provider refusal after
the processing acknowledgement emits a rejected receipt and retains that final
outcome across ciphertext retries; it never silently turns back into accepted.

`delivery.receipt.query` reads the original durable result without sending a
message again. Only the original authenticated controller, room, and session
may read it. Older unscoped records are not exposed through this query.
Receipts to a known controller use its device encryption directly, so a missed
task-key grant cannot hide a provider rejection or processing acknowledgement.
For existing chats, refusals before provider dispatch (missing task, disabled provider, or rejected
task capability) also persist a scoped rejected receipt before the relay box is
consumed. The original controller can recover that specific refusal after a
restart or lost response. Missing attachment recovery retains its existing
transport behavior; an admission refusal is never reported as agent activity.

A correlated `agentActivityAt` receipt follows confirmed provider activity from
the CLI stream or a desktop turn reported in progress. It is retained under the
original controller, room and session scope and survives receipt refresh. A new
Codex chat is linked to its original phone request and reports status when the
first turn starts.
