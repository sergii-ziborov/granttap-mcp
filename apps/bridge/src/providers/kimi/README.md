# Kimi Code CLI

Public entry is `index.ts`. The computer runs the person's installed `kimi`
([MoonshotAI/kimi-code](https://moonshotai.github.io/kimi-code/en/)) in print mode:
`kimi -p --stdin --output-format stream-json`, the prompt on stdin, `-S <session>` to continue,
`-m <alias>` for a chosen model and `--add-dir` for a message's staged attachments. The legacy Python
`kimi-cli` is archived and not supported.

The stream carries whole messages, not deltas, and names the session only in its last line
(`session.resume_hint`). Kimi Code writes a new session to `session_index.jsonl` in its data folder
(`KIMI_CODE_HOME`, otherwise `~/.kimi-code`) as soon as it opens it, so `session-index.ts` takes a
session that appeared for the task's folder after launch as the run's own, but only when exactly one
did. The last line still decides. As for Antigravity, GrantTap records the visible part of the
conversations it starts (`sessions/recorded-conversations`) and lists only those. Kimi Code reports no
token usage in print mode, so usage stays unknown.

Print mode runs every action without asking. Kimi Code's own deny rules still apply. GrantTap cannot
enforce Task access settings or Project rules inside it, so a Task or Project that has them refuses
Kimi Code (`project-policy/headless-admission.ts`), as it refuses Antigravity. The phone's permission
mode and effort are not passed: print mode has neither.

Coding agents treats `kimi` like the other CLIs (`device-management/`). Install runs the official
script (`https://code.kimi.com/kimi-code/install.sh`, PowerShell `install.ps1`) into
`~/.kimi-code/bin`. Sign in runs `kimi login`, Kimi's device login: the phone opens the page on
`kimi.com`/`kimi.ai` with its code, and the computer finishes once the person approves it there.
Its version is what `kimi --version` answers, asked once until the binary changes.
Sign-in status reads only whether `credentials/kimi-code.json` holds a token and is not revoked; a key in
`config.toml` or a keyring token reads as unknown. Update runs `kimi upgrade -y`, or npm / Homebrew for
those installs. Models are the aliases from `kimi provider list --json`; its providers part, which can
hold keys, is dropped unread.

A Kimi Code account runs in a pod (`../../agent-pods`, `KIMI_CODE_HOME=~/.kimi-code-<id>` mounted at the same
path): New Task's `account` picks it for a new chat, and the recorded conversation names it (`account`,
`accountLabel`), so every follow-up runs `kimi` in that pod again and is refused, not moved to the computer's own
Kimi Code, once the account is gone. The pod writes its `session_index.jsonl` in the account's folder, which this
computer watches for the run's session as for its own. The account's sign-in status reads that folder's
`credentials/kimi-code.json` here, and its sign-in runs `kimi login` in the pod. A pod's refusal (not ready, or a
folder it does not see) is passed on as it is, not as Kimi Code's stop. With a pod, Kimi Code counts as
available even where the computer has no `kimi` of its own.

A phone before build 395 refuses a whole device snapshot that names an agent past the first five, so
Kimi Code travels in `moreProviders`, and `kimiAvailable` tells newer phones it can start tasks here.
Automatic Task routing does not choose Kimi Code yet.

Licensed under the [GrantTap Commercial Source License](../../../../../LICENSE).
