# Continuation folder

Public entry: [`index.ts`](index.ts) (`inExistingFolder`), used by `runDelivery` in
[`../index.ts`](../index.ts) for every turn of an existing chat.

A chat continues in the folder its agent was last in, which is the last `cwd` its transcript
records. An agent that changed into a temporary folder leaves the chat there; once that folder
is gone (a restart cleans `/tmp`, a worktree is removed), the provider process cannot be started
in it at all and Node reports `spawn <provider binary> ENOENT` although the binary is present.
Every later message to the chat failed the same way, and the person saw only an answer that
never came.

Such a turn now runs in the closest folder above the missing one that still exists. Claude Code,
Codex, Cursor and Grok find the conversation by its id from any folder. The monitor log says once
per chat and folder: `The folder chat <id> was last in (<folder>) no longer exists; its turns run
in <folder>.` A new task is not moved: its folder is the person's choice.

Tests: [`tests/missing-folder.test.ts`](tests/missing-folder.test.ts).

Licensed under the [GrantTap Commercial Source License](../../../../../LICENSE).
