# Computer check

A phone asks each of its computers a short question every 30 seconds instead of waiting for reports.

- `computer.check` returns the last load measurement, installed agents, account limits and the live chats.
  The monitor starts no catalog scan. It checks transcript changes for active chats first, then idle chats,
  starting with the most recent in each group. After one second it starts no more file reads for this check.
  Remaining chats keep their published state and token counts. Only a fresh observation carries a `revision`,
  so the phone can request any window it still needs to verify.
- `chats.read` returns the current windows of several chats in one answer. The phone names the revision it holds, and
  an unchanged chat is only listed. An answer stops near 1 MB; the rest is in `remaining` and is asked for again.
  The phone sends the same request every five seconds for a chat on its screen, with `open`.

A phone that asks is no longer sent `machine.load` and transcripts unasked (`packages/core/outbound-scheduler/audience`),
so its answers do not wait behind them. A phone running an earlier app subscribes to chats and keeps receiving both.
Support is announced as `computerCheck` in the heartbeat.

License: this module is distributed under the GrantTap Commercial Source License
in the repository-root `LICENSE` file.
