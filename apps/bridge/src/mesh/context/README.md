# Project context delivery

Public entry: `project.ts`, used by the Mesh resource renderer.

Compact responses retain Task identity, peer Tasks, file claims, policy restrictions,
source event IDs, bounded history and expansion links. A decision already among the
shown events is named without repeating its text. The linked Cortex compiler receives the shown texts as
plain lines (`selection.ts`), only when enough of those lines repeat to outweigh the
packet's own wrapping, and never scans a repository for a compact answer. Its cited
content replaces the texts only when every visible event and knowledge record is covered
and the complete response is smaller in both characters and UTF-8 bytes. Otherwise the
response carries the compiler's state alone. Measured with Cortex 0.1.1: answers with long
repeated reports shrink by about a third; answers without repeats stay as they are. Full and legacy
reads remain explicit expanded views.

Failure reports remain attributed observations. A failed delivered run emits
structured failure data; memory stores an attempt, never a successful result.
Task-private attempts stay private unless an explicitly shared completion exposes
them to the Project. Tests: `tests/context/context-packet.test.ts` and
`tests/mesh/knowledge/failed-run.test.ts`.

License: [GrantTap Commercial Source License](../../../../../LICENSE).
