# Durable task wire contract

`TaskDispatch` in `index.ts` is the encrypted scheduled-operation wrapper exported
through the public protocol schema. It carries the immutable job ID, receiver
acceptance token, execution window and correlated user message or new task.
An existing-chat operation retains its exact session encryption scope.

Approval replies, configuration changes and transient attachment references
cannot be queued. Required files travel inline inside the encrypted operation.
The receiver checks the signed fields against the relay offer before durable
admission. The token is never stored in plaintext on the relay.

Tests live in `tests/wire.test.ts`.

## License

Licensed under the GrantTap Commercial Source License. See LICENSE and NOTICE.

## Pending native chats

`user.message.continue` names an original creation ID and has no native session
ID or workspace override. MCP 0.8.75 resolves it using the authenticated sender
and room before normal provider and Project validation. Older receivers reject
the unknown operation; it can never be interpreted as a new task.

## Reordering what the computer holds

`reorder.ts`: `task.queue.reorder` names two to 32 queued jobs of one chat, in the order the phone wants
them to start. `task.queue.reorder.result` answers only that phone: `completed`, or `refused` with a
`reason` (`started`, `missing`, `unavailable`; a code a phone does not know is still a refusal), and the
chat's queue on the computer afterwards: each job, its message, its place (`queuedAt`, a creation time in
milliseconds the phone sorts by) and whether it started. Computers that take it advertise
`taskQueueReorder: true` in `machine.heartbeat`. Tests: `tests/reorder.test.ts`.

`edit.ts`: `task.queue.edit` gives one such job new text (up to 32,000 characters, whitespace kept);
its attachments and everything else stay. `task.queue.edit.result` answers only that phone: `completed`
with the job and its new text, or `refused` with a `reason` (`started`, `missing`, `unavailable`,
`invalid`) and, while the computer still holds the job, the job with the text it keeps. Computers that
take it advertise `taskQueueEdit: true`. Tests: `tests/edit.test.ts`.

`control.ts`: `task.queue.control` cancels one job the computer has not started, or releases it (Send now).
`task.queue.control.result` answers only that phone: `completed`, or `refused` with `started`, `missing` or
`unavailable`. Computers that take it, and `user.message` with `queue`, advertise `taskQueueDirect: true`.
Tests: `tests/control.test.ts`.
