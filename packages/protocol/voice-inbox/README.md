# Voice Inbox protocol

Public entry: `index.ts`. Encrypted messages between the owner's devices and the one computer that
imports their recordings. Cards are drafts that a recorded conversation produced; nothing reaches an
agent until the owner runs a card.

`voice.inbox.list` lists pending cards (settled ones on request) and `voice.inbox.detail` one card with
its evidence. `voice.inbox.decide` runs, rejects or postpones a card; `voice.inbox.edit` changes its
text, agent or Project, or confirms its review reasons. Both name the revision, epoch and digest the
screen showed and carry a `commandId`: a stale screen is refused, a second device cannot launch the
same card twice, and a retried command gets the same answer. `voice.inbox.result` answers only the
requesting device, within one relay frame. `voice.inbox.changed` tells devices to list again and
carries ids only. `voice.source.status` reports the recording source's health without a token,
account id or recording title.

Cards carry the exact outgoing text and short quotes, never the meeting text around them. Nothing
here changes policy, pairing or access. The messages parse as part of `Payload`, but no computer
answers them until the importer ships, and it will say so in its heartbeat; until then a request is
ignored like any message this computer does not handle.

License: first-party code is under the GrantTap Commercial Source License in the repository LICENSE.
