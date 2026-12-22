# Google Antigravity CLI

Public entry is `index.ts`. The computer resolves the user's installed `agy`
binary and uses its documented [headless stream protocol](https://antigravity.google/docs/cli/headless/).
Prompts travel on stdin. Follow-ups
pass only the original conversation ID. The private recorded conversation owns
the visible history, live state, tool names and provider-reported token totals
of turns created in GrantTap. The catalog also looks for the local Antigravity App,
and IDE logs at Google's documented paths. It uses step status and timestamps
for observed rows, discards prompt and reasoning fields, and keeps the session
ID stable. Recent native RUNNING steps supply activity. A stale or finished step
counts as idle. Managed turns take precedence when the same native ID appears
in the two sources. A discovered conversation is opened in Antigravity for reply.
The Devices report uses the CLI's local version flag and time of the last
successful recorded turn.

Coding agents treats `agy` like the other CLIs (`device-management/`). Sign-in status is `agy login --status`:
exit 0 means signed in, exit 1 means signed out, and any other exit means unknown. A turn the CLI refused for
authentication still reads as signed out. Sign in runs `agy login --no-browser`. The phone opens
Google's page at `accounts.google.com`, the only sign-in host relayed for it. Google then shows a code, which
the person pastes on the phone; the code goes only to agy's stdin. Update runs `agy update`. Until
0.8.242 the row offered only Restart.

An Antigravity account runs `agy` in a pod (`../../agent-pods`), its folder `~/.gemini-<id>` mounted at the
pod's `/root/.gemini`, where agy keeps its sign-in and conversations. New Task's `account` picks it for a new
chat, and the recorded conversation names it (`account`, `accountLabel`), so every follow-up continues the same
conversation in that pod, and is refused, not moved to the computer's own agy, once the account is gone. Its
sign-in status is `agy login --status` in the ready pod (unknown before), and its sign-in `agy login --no-browser`
there. A pod's refusal (not ready, or a folder it does not see) is passed on as it is, not as agy's stop. With a
pod, Antigravity counts as available even where the computer has no `agy` of its own. GrantTap reads nothing of
the pod's `~/.gemini`: its catalog of pod chats is the recorded one.

The connection opts into terminal sandboxing and uses Antigravity's native
review setting. Actions requiring interactive confirmation can be refused by
the provider. A turn's `permissionMode` picks the native mode: `acceptEdits`,
`auto` and `plan` travel as `--mode`. `bypassPermissions` (the phone's "Allow all
actions") travels as `--dangerously-skip-permissions` and lets Antigravity approve
every action itself, still inside the terminal sandbox. GrantTap rejects this route when it cannot enforce applicable
Task access settings or Project rules. Only rules a Project actually has count:
the repository's or Project's restrictions, or a policy this computer has seen
the Project governed by. Setup turns the Project rules feature on for every
computer. Until 0.8.243, that alone refused Antigravity in every Mesh Project
(`tests/admission.test.ts`). For attached files, GrantTap stages each
message in a private directory and passes only that directory to Antigravity as
an additional workspace. The visible history keeps file names. Supported versions
advertise Antigravity separately from the legacy
provider preference payload. Local tests exercise creation and actual continuation
through the bridge, independent of provider auth or network, with a fixture CLI.

Licensed under the [GrantTap Commercial Source License](../../../../../LICENSE).
