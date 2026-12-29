# A message read in the middle of a turn

`withMidTurnMessage` turns Claude Code's `queued_command` attachment back into the person's message, for the chat's
history and its latest request. The phone also needs that row: it confirms that a message sent with Send now
([`reply/open-run`](../../../../reply/open-run/README.md)) reached the chat. Tests: `tests/`.
Licensed under the [GrantTap Commercial Source License](../../../../../../../LICENSE).
