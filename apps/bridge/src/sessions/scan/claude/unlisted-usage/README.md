# Usage of unlisted Claude chats

The catalog reader keeps the tools and account usage of the chats it lists. An older chat still counts in the usage of
the last days, and its transcript can be hundreds of megabytes. `unlistedClaudeUsage` reads it in one-megabyte pieces
and keeps the counted result until the file changes, so memory does not follow the size of the transcript.

License: [GrantTap Commercial Source License](../../../../../../../LICENSE).
