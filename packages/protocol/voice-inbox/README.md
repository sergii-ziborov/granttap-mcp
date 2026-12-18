# Voice Inbox protocol

Public entry: `index.ts`. Encrypted messages between the owner's devices and the one computer that
imports their recordings. Cards are drafts that a recorded conversation produced; nothing reaches an
agent until the owner runs a card.

`voice.inbox.list` lists pending cards (settled ones on request) and `voice.inbox.detail` one card with
its evidence. A device that already has the cards keeps a marker, the newest `updatedAt` it received,
and lists with `since` and `limit`: only the cards changed after it, settled ones included, newest first
and no more than asked, with no further page, so a change or a return to the app never lists everything
again. `voice.inbox.decide` runs, rejects or postpones a card; `voice.inbox.edit` changes its
text, agent or Project, or confirms its review reasons. Both name the revision, epoch and digest the
screen showed and carry a `commandId`: a stale screen is refused, a second device cannot launch the
same card twice, and a retried command gets the same answer. `voice.inbox.result` answers only the
requesting device, within one relay frame. `voice.inbox.changed` tells devices to list again and
carries ids only. `voice.source.status` reports the recording source's health without a token,
account id or recording title. `voice.source.manage` connects, checks, syncs, pauses or forgets the
source; connect opens the source's page on the asking device through `signin.request`.
`voice.inbox.settings` gives the computer the owner's routing setup: computers with their models,
Projects with the computers they live on, voice names and start phrases. `voice.inbox.delivery`
reports what happened to the task a device sent for a run card. The heartbeat says `voiceInbox` when a
computer answers these messages, `voiceInboxImporter` when a source is connected there and
`voiceInboxSince` when its list takes `since` and `limit`.

Cards carry the exact outgoing text and short quotes, never the meeting text around them. Nothing
here changes policy, pairing or access.

License: first-party code is under the GrantTap Commercial Source License in the repository LICENSE.
