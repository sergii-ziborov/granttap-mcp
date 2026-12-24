# Computer check

A phone asks each of its computers a short question every 30 seconds instead of waiting for reports.

- `computer.check` is answered at once from memory: the last load measurement, installed agents, account limits and
  the live chats with their state. No scan is started. Each chat carries an opaque `revision` of its transcript.
- `chats.read` returns the current windows of several chats in one answer. The phone names the revision it holds, and
  an unchanged chat is only listed. An answer stops near 1 MB; the rest is in `remaining` and is asked for again.
  The phone sends the same request every five seconds for a chat on its screen, with `open`.

A phone that asks is no longer sent `machine.load` and transcripts unasked (`packages/core/outbound-scheduler/audience`),
so its answers do not wait behind them. A phone running an earlier app subscribes to chats and keeps receiving both.
Support is announced as `computerCheck` in the heartbeat.

License: this module is distributed under the GrantTap Commercial Source License
in the repository-root `LICENSE` file.
