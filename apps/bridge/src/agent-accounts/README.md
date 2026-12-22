# Agent accounts

`index.ts` is the public entry point. This module owns extra agent accounts on one computer, chosen from the
phone: a "Work" and a "Home" sign-in side by side. Most of what follows is about Claude Code accounts; Kimi Code
and Google Antigravity accounts exist only in a pod (`agent: "kimi"` or `"antigravity"` with `accountPod`, folder
`~/.kimi-code-<id>` or `~/.gemini-<id>`), and `../agent-pods/README.md` describes them. The computer's default Claude Code config
(`~/.claude`, or whatever the computer already uses) is not one of them and works as before. An account can also
run in a pod, a Podman or Docker container that sees only its folder and chosen project folders; see
`../agent-pods/README.md`. Everything below holds for it too, except that its Claude Code runs in the pod and its
folder gets no GrantTap hooks or MCP server.

An account is an extra Claude Code sign-in kept in its own config folder, `~/.claude-<id>` (on Windows
`%USERPROFILE%\.claude-<id>`). Claude Code is pointed at it with `CLAUDE_CONFIG_DIR=<folder>`. A computer has
at most 8 accounts of all agents together.

## Registry

`registry.ts` keeps `<GrantTap config folder>/agent-accounts.json`,
`{ "version": 1, "accounts": [{ id, agent, label, createdAt }] }`, written atomically with mode 0600. The id
is the label as a lowercase ASCII slug (`Work` → `work`, `Client X` → `client-x`, `Café` → `cafe`); a label
with no Latin letters or digits, such as "Работа", becomes `account`, and a taken id gets `-2`, `-3`… A
missing or unreadable registry has no accounts; rows that are not accounts are skipped.

## Adding and removing (`device.manage`)

`device-actions.ts` carries out the phone's requests. Each needs `computerId` and `agent`: `claude`, `kimi` or
`antigravity`, the new account's agent for `account-add`; removal and a pod's retry act on the account by its id.

| Request | Fields | What happens |
| --- | --- | --- |
| `account-add` | `accountLabel` (1–40 characters, trimmed, no control characters) | Records the account and makes its folder (0700). A folder left by an earlier account of that id is used again, with its chats and sign-in. Installs what GrantTap installs for the default config (`setup.ts`), then answers with a snapshot listing the account. It does not sign in. |
| `account-remove` | `account` | Refused while GrantTap runs a chat of that account, or while it signs in. Otherwise only the registry entry goes: the folder, with the person's chats and sign-in, stays, and the answer says so. |
| `provider-login`, `provider-login-code`, `provider-login-cancel` | `account` (optional) | The usual Claude Code sign-in (`claude auth login`) with `CLAUDE_CONFIG_DIR` set to the account's folder. Its progress carries `account`. A sign-in for the default account and one for each account can be open at once; a code or cancel names the account it is for. |

`setup.ts` installs into the account's folder the approval and prompt hooks in its `settings.json`, through
the same installer as the default config (`installClaudeHook` with that folder), and registers the GrantTap
MCP server in its user config `<folder>/.claude.json` as `granttap`: this runtime's launcher
(`node <runtime>/bin/granttap-mcp.mjs mcp`), like the hooks beside it. Every other key, and a `granttap`
server already there, is kept. The status line is not installed there: it reports the default account's usage.
A config that cannot be read is left alone, and the answer says what was not installed.

Every snapshot (`snapshot.accounts`) lists each account: `id`, `agent`, `label`, `authentication`
(`signed-in`, `signed-out` or `unknown`), `activeRequests` (GrantTap's own runs of it) and `createdAt`. A
computer that supports accounts always sends the array, possibly empty; the phone reads its presence as the
capability.

## Sign-in state

`authentication.ts` reads `claude auth status --json` with the account's folder, at most 8 seconds, and
keeps the answer a minute. The management snapshot reads it again when it is older than that. The catalog
(`sessions.status`, `agentAccounts`) never waits: it says `unknown` until the first read ends and starts a new
read in the background once a minute has passed. A finished sign-in, or a removal, drops what was read. A run
of an account that is refused for sign-in does not mark the default Claude Code as signed out.

## Chats of an account

`chats.ts` decides everything about where a chat belongs:

- `claudeTranscriptRoots` lists the default projects folder, then each account's `<folder>/projects`. The
  catalog reads the newest transcripts of all of them together and tags a chat found in an account's folder
  with `account` and `accountLabel`, in the live list, history and history pages. A default-account chat
  carries neither and reads exactly as before. A lookup of a Claude transcript by chat id searches every root.
- `claudeAccountOfSession` is the one resolver of a chat's account: the account New Task started it in
  (remembered by the id the chat is given before it starts), else the account whose folder holds
  `<project>/<sessionId>.jsonl`. With no accounts it answers at once.
- `claudeAccountEnvironment` is the one place that adds `CLAUDE_CONFIG_DIR`. Every Claude Code process
  GrantTap starts for a chat of an account carries it: a phone message, a new chat with `account`, a resume,
  `/compact`, a limit or background continuation, an answer and a restart, through `runProcess` and
  `providerProcessEnvironment` in `../reply/process`. Without an account the environment is handed on as it is,
  except an account's folder GrantTap itself inherited (started from that account's chat or terminal): a
  default-account run drops it, and the monitor drops it at start (`releaseInheritedAccountFolder`), so it
  never reads that account's sessions, usage or models as the default's. A folder the person set stays.

A new chat from the phone (`user.message` without `sessionId`, `agent: "claude"`, `account`) starts in that
account; an account no longer on the computer is refused with the reason. On a follow-up the chat's own
account is used and the field is ignored. Compaction looks for a Claude Code that holds the chat open in the
account's own `sessions` folder.

Tests live in `tests/` and use a temporary home folder, GrantTap config folder and stand-in `claude`.

License: this module is distributed under the GrantTap Commercial Source License in the repository-root
`LICENSE` file.
