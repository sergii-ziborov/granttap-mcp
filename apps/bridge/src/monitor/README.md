# Session monitor

`index.ts` owns discovery, subscriptions and phone delivery for this computer.
Chat catalogs publish independently of background Mesh enrichment. The Mesh
publisher reuses known native identities and yields between Projects.

Routing leadership requires a connected relay socket. An offline primary
releases its lease when polled, allowing an online peer to handle phone commands
immediately. Reconnecting restores the primary's priority without restarting
the coding providers or changing pending message identities.

Architecture responses acknowledge their explicit request. Coalesced builds
retain every controller's receipt; periodic cached reports remain ordinary Mesh
snapshots. Repository analysis uses its own Engine socket to keep policy and
Backbone requests responsive.

`project.code_file.query` is answered by `../code-file-sections/relay.ts`: the first answer
(the file's sections, why there are none, or `analyzing`) goes to the asking phone before the
handler returns, and an analysis it needs runs on without holding the relay loop.

Integration tests remain in `tests/monitor`; background publication tests live
beside `mesh-publication`. This module uses the repository GrantTap Commercial Source License.

`message-delivery/index.ts` reserves the durable delivery lease, then
emits a non-terminal processing receipt only after workspace, attachment and
provider validation. Duplicate validated requests replay that receipt without
starting another provider run. A message is delivered once the agent has
taken it: `message-delivery/acceptance.ts` reports an immediate failure as that
failure and accepts a run still going after a short window, so the
eleven-minute lease only has to cover that window. The answer, or the reason a
long run stopped, reaches the chat when the run ends; unattended runs are
bounded at six hours. New-task startup events are status updates; the
correlated result is terminal. Delivery integration tests live in `tests/delivery`.

A missing staged attachment rejects that transport attempt so the phone can
resend its saved bytes. The task origin stays pending while the file is resent,
keeping its queued follow-ups eligible for the eventual native chat.

The routing monitor writes one line for each phone request it drops
(`dropped-requests/`): one it cannot open or read, and one whose
handler failed before answering, such as an answer the relay queue gave up.
The line names the request's type and the reason, never its contents or keys,
and repeats at most once a minute with a count. Monitors that do not route
stay quiet; the router answers or says why it did not.
