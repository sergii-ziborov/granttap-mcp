# Pod recipes

`index.ts` is the public entry point; `../index.ts` re-exports what the rest of the runtime uses. One recipe per
agent a pod can run (`POD_AGENTS`, sent as the snapshot's `podAgents`): where the agent's own Linux installer
puts it, where the account's folder is mounted, the environment set in the container, how a run's arguments
change in a pod, and how its sign-in is read. See `../README.md` for what the pod does with them.

| Agent | Executable in the pod | Account folder on this computer | Mounted at | Environment |
| --- | --- | --- | --- | --- |
| `claude` | `/root/.local/bin/claude` | `~/.claude-<id>` | the same path | `CLAUDE_CONFIG_DIR=<folder>`, `IS_SANDBOX=1` |
| `kimi` | `/root/.kimi-code/bin/kimi` | `~/.kimi-code-<id>` | the same path | `KIMI_CODE_HOME=<folder>` |
| `antigravity` | `/root/.local/bin/agy` | `~/.gemini-<id>` | `/root/.gemini` | none |

agy keeps its sign-in, settings and conversations in `~/.gemini` and has no setting to move it (its installer
and binary were read 2026-12-21), so the account's folder becomes the container's `~/.gemini`; GrantTap reads
nothing of agy's own files, so the different path inside costs nothing. Kimi Code keeps them in `KIMI_CODE_HOME`,
so its folder sits at the same path inside and out, and GrantTap reads Kimi's `session_index.jsonl` and token file
there directly.

Sign-in status: Claude Code's `auth status --json` and agy's `login --status` (exit 0 signed in, 1 signed out) run
in the pod once it is ready; Kimi Code's `credentials/kimi-code.json` is read in the account's folder on this
computer, also before the pod runs.

`chats.ts` (`podAccountForChat`) decides which pod a Kimi Code or Antigravity chat runs in: the account New Task
chose for a new chat, the one its recorded conversation names for a follow-up. A follow-up whose account was
removed is refused instead of running in the computer's own sign-in.

Tests live in `../tests/` (`kimi.test.ts`, `antigravity.test.ts`).

License: this module is distributed under the GrantTap Commercial Source License in the repository-root
[LICENSE](../../../../../LICENSE).
