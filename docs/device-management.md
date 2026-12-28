# Computer controls from GrantTap

MCP 0.8.109 adds the paired-controller `device.manage` protocol. The iOS client
must also support these controls. A computer without an installed, connected
MCP cannot execute remote commands; install and pair MCP on that computer first.

Status reports the version of the running package, its process epoch, the
selected installed version, disposable cache sizes and native CLI sign-in
status. Credential presence/status is separate from a successful agent turn.
The first reply gives the running MCP version and local installation details while
sign-in, storage and update checks continue. Sign-in can show as unknown until the
checks finish. The phone confirms a restart only when it sees a new process epoch.
If the connection drops, the relay can keep each encrypted status reply for up to
one minute for the requesting phone. This retry applies only to status readings.

Explicit update uses the existing verified npm installer and rollback selection.
It can be requested with automatic updates off without changing that preference.
Activation waits for work to finish; managed macOS launch agents can then be
restarted from the phone. With automatic updates on, the monitor holds newly queued
phone messages for up to ten minutes so that the work it cannot hand over can end and
the selected version can start; chats' running turns are handed over to it instead.
While a newer runtime waits, the status snapshot carries `runtimeUpdateHold`: `phase`
(`holding`, `handing-over`, `waiting`, `start-check-failed`), `since`, `holdUntil`,
`nextAttemptAt`, `afterRunsEnd`, `attempts`, `blockers` (each `kind` `run`, `answer`,
`approval`, `sign-in`, `maintenance` or `command`, with the chat `sessionId` or
`newTask` provider, `since` and `count` where they apply), `survivingRuns`,
`updatedAt`, and `summary`, one readable sentence. Older clients ignore it.
Development checkouts are not replaced remotely.

Cache cleanup is restricted to rebuildable repository indexes and obsolete
immutable MCP downloads. The running package, selected package and rollback
package are preserved. Other running package processes are checked before
removal; failed process inspection preserves all packages. Symlinks are not
followed. Installation and cleanup share an exclusive lock. Chats, provider
sessions, projects, pairing and credentials are outside this operation.

Sign-in starts the provider's own CLI: Grok/Codex device authorization, Claude
Code manual browser authorization, or Cursor login. The requesting controller
receives only a bounded HTTPS provider challenge and optional device code.
Claude's returned authorization code goes to that exact CLI's stdin. Challenges
expire, can be cancelled, and are never submitted as chat messages. Tokens stay
in the provider's native credential store. The person completes authorization
on the provider page; receiving a URL alone is not a completed sign-in.

Restarting a provider stops only CLI processes started by this GrantTap process
and verifies a fresh CLI launch. Interrupting an active owned request requires
the explicit interrupt option. It does not restart unrelated desktop sessions
or log anyone out. Subsequent messages start a fresh provider connection.

Requests require the authenticated machine room, an approved controller key,
the observed computer identity for mutations, and a recent timestamp. Retries
with the same request ID return the same operation; changing its meaning is
rejected. Sign-in results go only to the requesting peer, with a short TTL and
without durable mailbox storage.

Regression tests cover controller/room/computer isolation, request idempotency,
native login challenge formats, code ownership/cancellation/expiry, UTF-8
streams, launchd Node PATH recovery and preservation during cache cleanup.

The latest sign-in state is replayed privately when its controller refreshes status.
This restores completion after a phone returns from the browser without starting
another login, resending a prompt, or retaining terminal authorization codes.

MCP 0.8.111 adds provider-update controls for Claude Code, Codex CLI, Grok CLI and Cursor CLI. Each runs its own fixed updater (or its owning npm/Homebrew installer) on the selected computer; desktop Claude can install the latest native CLI. An explicit update probes versions before and after, caches the observed version, and refuses active GrantTap requests for that provider or an active sign-in. Background recovery asks for the original operation ID; it returns the saved private result without running the update again. Older clients can ignore the optional updateSupported capability.

MCP 0.8.241 adds `provider-install` for a coding agent that is missing. The phone names only the agent; the computer runs that vendor's own documented installer from its own HTTPS address (`claude.ai`, `chatgpt.com`, `cursor.com`, `x.ai`, `antigravity.google`, and since 0.8.255 `code.kimi.com` for Kimi Code), downloaded in full before it runs: a shell script on macOS and Linux, a PowerShell script on Windows. Each installs where GrantTap already looks, so the next status shows the agent without a new PATH. A provider row carries `installSupported: true` only while the agent is missing and this computer can run its installer; older phones ignore it, and older computers never offer it.

MCP 0.8.255 adds Kimi Code CLI (`kimi`) as a coding agent: install from `code.kimi.com`, sign in with `kimi login` (Kimi's device page opens on the phone, and the computer finishes once it is approved there), sign-in status from its token file only, and update with `kimi upgrade -y` or its npm/Homebrew installer. A phone before build 395 refuses a status snapshot whose `providers` name a sixth agent, so Kimi Code travels in `moreProviders`; older phones ignore that field.

On Windows, npm installs a tool as a `.cmd` shim beside an extensionless Git Bash script, and Node starts neither without a shell. Since 0.8.241 every start of a coding agent (sign-in, sign-in status, version, restart, update, chats, model lists) goes through `apps/bridge/src/tools/launch.ts`: an npm shim runs its script under the monitor's Node with no shell, a native `.exe` runs directly, and any other batch file goes through `cmd.exe` only with arguments `cmd.exe` gives no meaning to. Runtime updates on Windows run npm's own `npm-cli.js`; before 0.8.241 they ran the Git Bash script and a Windows computer never updated itself.

A Codex copy bundled with the desktop app is preserved. Its update action uses
the [official standalone installer](https://learn.chatgpt.com/docs/cli) with
noninteractive input and then resolves the native `~/.local/bin/codex` copy,
including under launchd's stripped PATH. An explicit binary override keeps
priority. Version output retains prerelease suffixes so an alpha is not shown
as a stable release. Regression tests simulate installer output and verify the
original app binary remains unchanged.

MCP 0.8.113 reads installed Grok download versions and the bundled Codex CLI’s
own package manifest without launching either provider. Codex prerelease suffixes
are retained; missing or unsupported manifests remain unknown.

## A second Claude Code account

A computer can keep up to 8 extra Claude Code sign-ins beside its own, chosen from the phone, for example
"Work" and "Home". Each lives in its own Claude Code config folder, `~/.claude-<id>` (on Windows
`%USERPROFILE%\.claude-<id>`), and Claude Code runs there with `CLAUDE_CONFIG_DIR`. The computer's default
Claude Code config is not one of them and keeps working as before. `account-add` (with `accountLabel`) makes
the folder and installs GrantTap's Claude Code hooks and MCP server into it; it does not sign in.
`provider-login` with `account` runs Claude Code's own sign-in for that folder, beside any sign-in for the
default account. `account-remove` (with `account`) is refused while GrantTap runs a chat of that account or
signs it in; otherwise GrantTap stops using the account and the folder, with its chats and sign-in, stays on
the computer. The status snapshot's `accounts` lists each account with its sign-in state and active runs.
Chats whose transcripts live in an account's folder are tagged with it in the catalog, and every run GrantTap
starts for them uses that folder. See [agent accounts](../apps/bridge/src/agent-accounts/README.md).
