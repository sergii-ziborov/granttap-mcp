# Prepared task transfers

Public entry: `index.ts`. Preparing a destination persists the stable Task,
original title, isolated worktree, provider/model and complete visible context.
It does not invoke an agent. The first user message creates one native execution;
subsequent messages resume that execution behind the stable prepared chat id.

A comment written while moving the Task is that first message: `first-message/`
puts it into the prepared chat's own durable queue once the move is accepted, so
the agent starts with it at once. Its id comes from the move, so a repeated
request finds the same message. Without a comment the chat waits for one.

The provider runs under a session id of its own. `chatIdOf` gives the chat the
person sees for it; hooks, approvals and MCP calls use it, so a question of the
agent and the chat's mode belong to one chat. Every provider binds its id before
the first answer. Claude Code is given its id before it starts, so a launch that
left no transcript is treated as one that never opened a chat.

The private context file is checksummed and survives process restart. Missing or
oversized context refuses preparation instead of silently dropping history.
A launch is recorded before invoking the provider. An interrupted first launch
requires inspection and cannot automatically create a second native execution.

Native catalog sweeps never close a prepared alias. The catalog can repair an
older false closure from the retained accepted receipt and checksummed, unstarted
preparation. It does not supersede a later transfer, reopen completed work, or
invent consent to resume the source. Existing Task ownership, the accepted
receipt, and a newer live observation keep availability through delayed snapshot
merges without changing the persisted execution format.

Tests: `tests/prepared.test.ts` covers preparation, restart, model/effort forwarding,
context persistence, stable catalog identity and ambiguous first submissions.

Licensed under the GrantTap Commercial Source License. See LICENSE and NOTICE.

The first Grok turn binds its confirmed native session before the final answer,
so the transferred Task can publish live native history while the turn runs.
The durable launch remains in progress and cannot start another execution.

Repeated Grok and Cursor transfers resolve the admitted native execution and
carry every inherited context page before the current visible native history.
Grok capture reads the persisted restore transcript, preserving history across
model-context compaction; incomplete native input refuses a partial transfer.

Provider-readable text and images are regenerated from the checksummed archive
inside `workspaces/task-context`, outside the source checkout and trust-state
directory. Existing workspace tool policy applies; pairing keys, policy and the
authoritative archive remain protected. `tests/provider-context.test.ts` covers
read access, mixed protected paths and regeneration after provider-side edits.

Cursor also binds the confirmed native session before its first prompt, so a
prepared transfer can expose that execution while a tool or question is active.

Local folders without Git can transfer to another enabled provider on the same
computer. `workspaceMode: local_directory` carries no invented commit or branch.
The destination reuses the exact admitted folder and tells the provider its files
are shared with the source chat. Checkpoint, push, cloud and cross-computer file
transfer require Git and are refused for this mode. Preparation still persists
complete context before the first message.

The first Codex turn binds the native thread after Codex confirms that the turn
started, so the destination chat can publish live activity before the answer.
If a previous monitor lost the link, discovery can reattach a completed Codex
rollout to an interrupted transfer. It checks the exact first request, workspace,
and completed turn, then reuses the transfer's chat and history. Ambiguous
matches remain waiting. Recovery does not run the provider again.
