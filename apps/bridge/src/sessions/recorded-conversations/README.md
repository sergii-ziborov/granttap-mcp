# Recorded conversations

Public entry is `index.ts`. These private visible transcripts preserve state for
provider executions managed by GrantTap. Each provider keeps a separate directory
and each conversation keeps its original provider, native ID, and workspace.
The Cursor storage names and entry identities stay compatible with existing chats.
Readers page the append-only visible history and include a live answer only on
the current page. Provider adapters decide which native events belong in it.

Licensed under the [GrantTap Commercial Source License](../../../../../LICENSE).
