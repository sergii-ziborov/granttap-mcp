# Phone watch

Decides whether anybody reads what this computer reports, so that a computer nobody looks at stays quiet.

| State | When | What goes to the relay |
| --- | --- | --- |
| awake | a phone spoke in the last 90 seconds (an earlier app: in the last hour) | everything, as before |
| looking | after that | one heartbeat a look: 10 times every 30 seconds, then 10 times every 5 minutes |
| quiet | no phone answered 20 looks | nothing; the socket stays open for a phone to speak |

Any phone keeps the computer awake; it is away only when all of them are. The first message from a phone (opening the
app sends one) brings heartbeats, the chat list and Project maps back at once.

Approvals, questions, sign-in requests, answers and receipts are sent in every state. Agents, queued messages,
automations and limit continuations run by themselves: without a phone the chat list is still read for them, every
minute while an agent works and every five minutes otherwise, or at once when a waiting message needs it.

`packages/core/relay-client.ts` holds replaceable broadcasts back through `replaceablePaused`; the polls of the account
service, the endpoint directory, Project configurations and Lock Screen cards follow the same watch.

License: this module is distributed under the GrantTap Commercial Source License
in the repository-root `LICENSE` file.
