# Task activities

The public entry point is `index.ts`. A leader publishes an encrypted preview of
its existing root catalog to a phone-created Live Activity. It never scans a
provider or treats an idle execution as a completed Task. Project/Task identities
deduplicate executions; provider children remain inside their root conversation.

The phone enrolls an independent, expiring preview key encrypted to this computer.
Every publish revalidates its controller and activity scope. The relay receives
only ciphertext, opaque identities and delivery metadata. Privacy mode excludes
computer names and task text before encryption. Catalog freshness, not delivery
time, determines when the card becomes stale.

The card's two rows are the Tasks working now, then those waiting for the person,
then the most recent, and it counts how many are working. A chat is named as the
phone's list names it, by the person's latest request: the Claude transcript
reader keeps that request in this process only (`latest-requests.ts`), never in
the published catalog. A Mesh Task keeps its own name; a chat with neither reads
as its folder.

The header shows what each agent has left of its account-wide limit, the tighter
of its windows, as the phone's Usage reads this computer's reports. A limit of one
model alone, a lapsed window and a report over a day old are left out; a report
the provider has not renewed for ten minutes is marked as held. Privacy mode
leaves the limits out with the rest of the details.

Claude, Codex, Grok and Cursor travel in `limits`. Google Antigravity's own
(Gemini) limit travels in `moreLimits`, because phones before build 385 reject an
unknown agent in `limits` together with the whole update, but ignore a field they
do not know. Before 2026-12-12 the card showed no ring for Antigravity.

HTTP delivery has its own bounded, single-flight lane. An unavailable APNs route
does not block relay heartbeats or ordinary task delivery. Updates are coalesced
and the system may further limit Live Activity refreshes. Existing clients keep
their ordinary notifications.

This source is covered by the GrantTap Commercial Source License in `LICENSE.md`.
Third-party dependencies retain their own licenses and notices.
