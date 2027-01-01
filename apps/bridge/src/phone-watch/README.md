# Phone watch

Decides whether anybody reads what this computer reports, so that a computer nobody looks at stays quiet.

| State | When | Direct phone reports |
| --- | --- | --- |
| awake | a phone spoke in the last 90 seconds (an earlier app: in the last hour) | live reports |
| looking | after that | one heartbeat a look: 5 times every 30 seconds, then 10 times every 5 minutes |
| quiet | no phone answered 15 looks | no probes, the listener stays available |

Only the phone opens a connection to the computer. These probes use the computer's
existing direct transport. They never request a phone IP or dial an inbound phone port.
After silence, authenticated address lookups can wake five fast probes through the
next scheduled address announcement. An indication does not refresh presence, restart
an active search or trigger a catalog scan. A new direct message restores normal service.

Any phone keeps the computer awake; it is away only when all of them are. The first message from a phone (opening the
app sends one) brings heartbeats, the chat list and Project maps back at once.

Approvals, questions, sign-in requests, answers and receipts are sent in every state. Agents, queued messages,
automations and limit continuations run by themselves: without a phone the chat list is still read for them, every
minute while an agent works and every five minutes otherwise, or at once when a waiting message needs it.

`packages/core/relay-client.ts` holds replaceable broadcasts back through `replaceablePaused`; the polls of the account
service, the endpoint directory, Project configurations and Lock Screen cards follow the same watch.

License: this module is distributed under the GrantTap Commercial Source License
in the repository-root `LICENSE` file.
