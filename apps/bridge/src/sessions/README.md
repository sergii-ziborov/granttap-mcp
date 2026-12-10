# Native session catalog and activity

Public entry: `index.ts`. Provider readers discover local executions and keep
their native source identity for explicit chat and nested-conversation requests.
`session-activity.ts` owns provider selection and bounded child replies.
`catalog.ts` owns provider selection and bounded live/history catalogs. The
monitor uses cooperative Codex and Claude readers, yielding between timed batches
so discovery cannot monopolize relay callbacks. Synchronous CLI readers use the
same parsers. Published native bindings stay readable until a complete scan
replaces them; checkout verification caches belong to one scan across its yields.

The Claude reader reads the default projects folder and each extra Claude Code account's
`<folder>/projects` together, newest transcripts first, and tags a chat found in an account's folder with
`account` and `accountLabel`; a lookup of a Claude transcript by chat id searches all of them
([agent accounts](../agent-accounts/README.md)).

Claude root records update the current working folder and branch as the native
conversation moves. Its launch directory is not a permanent repository binding.
Sidechain folders cannot replace the root conversation's checkout. When the
launch folder is inside a repository, the current folder decides, unless
sustained recent tool work shows another checkout. When it is a parent folder
such as `~/dev`, the chat belongs to the repository it most recently changed
(Write, Edit, MultiEdit, NotebookEdit, or `git -C <path> commit`), found by
walking up for `.git` without running Git; the current folder decides only
until such a change is known. Catalog linking verifies the chosen Git root while
preserving the existing Task and Project identities. A checkout with its own
remote found this way is recorded on the execution but not bound to the
folder's Mesh, so new chats in it go to its own Mesh
([folder Meshes](../mesh/local-remote/README.md)).

Codex host question-reply envelopes remain intact in conversation history but
cannot name a Task. A native title containing that transport JSON, including a
clipped older title, yields to the person's request from the bounded log head.
Ordinary JSON requests and quoted markup remain eligible human titles.

A pasted Claude image appears as an attachment. The label Claude Code writes
beside it (`[Image: source: …]`, `[Image #1]`) is dropped from the chat, title
and child title when that block holds only labels and the message carries the
image; any words the person typed with it stay.

A user row Claude Code marks `isMeta` is its own text in the person's turn: the body of a skill it
loaded or of a command it expanded. It is not a chat message from the person, and it names neither the
chat, nor a child chat, nor the chat's latest request. Up to 0.8.242 a PC chat showed the whole
workflow-authoring skill as the person's message, under the title "Workflow authorin…"
([`tests/activity/meta-rows.test.ts`](scan/claude/tests/activity/meta-rows.test.ts)).

Claude child reads use only the requested owned log and its bounded recent
window. Native `agentId` remains authoritative when it differs from the filename;
the scanner records that mapping. Parent and sibling logs are not reparsed for
each child request. Old records outside that recent window are not included in
the child snapshot. Root chat pagination remains in `TranscriptHistory`.

Each scan also reports, per session and never published, whether it was
started headless, how its first request opened, and the commands it ran that
start another provider headless (`Scan.lineage`). The catalog uses them to name
the chat that started a chat (`startedBy`,
[chats started by another chat](../started-by/README.md)).

Each reader also counts a chat's tokens per clock hour in its cached state, never in `SessionInfo`;
the usage status publishes what each period spent from those counts
([token usage](token-usage/README.md)).

Feature tests live in `tests/`; the reusable multi-provider conversation harness
lives in the repository `tests/thread/` directory.

## Grok Build history

Grok discovery reads the local session summaries and visible conversation history.
Both role-based records and current typed user/assistant records are supported.
Typed user records must have a valid prompt index. Environment preambles, synthetic
reminders, system messages, and hidden reasoning are excluded from the timeline.
Rows without timestamps use recorded native prompt clocks, keeping resumed
answers below the current request. Native completion marks the final visible
answer. Existing entry IDs replace cached timestamps without duplicating history.
Session continuation uses the installed Grok CLI and its existing authentication.

Prepared transfer chats retain their stable Task identity and are ranked again
after native-session aliasing, before the bounded live and history windows.
A transferred chat therefore keeps its native activity position instead of
being appended behind older chats and disappearing from the phone's catalog.

## License

Licensed under the GrantTap Commercial Source License. See LICENSE and NOTICE.
