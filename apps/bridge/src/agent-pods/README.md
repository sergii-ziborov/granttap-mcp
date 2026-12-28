# Agent pods

`index.ts` is the public entry point. A pod is an extra agent account (`../agent-accounts`) whose agent runs in a
Podman or Docker container on the same computer, with its own sign-in: a "Work" subscription beside a "Home" one,
each sealed off from the rest of the computer. Mac and Linux; Windows would first need its paths translated into
the engine's Linux machine.

A pod runs Claude Code, Kimi Code or Google Antigravity's `agy` (the snapshot's `podAgents`). What differs between
them (installer, executable, where the account's folder is mounted, the environment, how the sign-in is read)
is one recipe each in `recipes/`; see [`recipes/README.md`](recipes/README.md). A Claude Code account may also
run on the computer itself; a Kimi Code or Antigravity account exists only as a pod, and `account-add` without
`accountPod` is refused for them.

## What a pod sees

The container (`granttap-pod-<id>`, image `node:22-bookworm`, labelled `granttap.pod=<id>`) mounts only:

- the account's folder, where the agent keeps its sign-in, settings and chats: `~/.claude-<id>` and
  `~/.kimi-code-<id>` at their own path, `~/.gemini-<id>` at `/root/.gemini`, since agy cannot be told to look
  elsewhere;
- the project folders chosen when the pod was added (1 to 8);
- the folder where a phone message's attachments are staged, read-only.

Project folders are mounted at their own path, so a chat's folder reads the same inside and outside the pod.
GrantTap finds a Claude Code pod's chats in its transcripts, where it finds every account's; a Kimi Code or
Antigravity pod's chats are the ones GrantTap recorded itself (`../sessions/recorded-conversations`), each naming
its account, and a follow-up runs in that same pod. A follow-up whose account was removed is refused rather than
run with the computer's own sign-in. The rest of the home folder, GrantTap's keys and pairings, and the
computer's environment stay outside. Only the recipe's own paths are set (`CLAUDE_CONFIG_DIR` and `IS_SANDBOX=1`,
or `KIMI_CODE_HOME`); settings Claude Code reads from its environment (`CLAUDE_CODE_*`) and the Mesh project's
environment pass in by name, never on a command line.

Nobody can approve a tool action live inside a pod, and GrantTap's hooks would point at a runtime the pod cannot
see. So a pod's folder gets no GrantTap hooks or MCP server, and Claude Code runs there with
`--permission-mode bypassPermissions` (and `IS_SANDBOX=1`): the container is the boundary the person chose.
Kimi Code's print mode already runs every action without asking, and agy keeps the mode the chat asked for and
its terminal sandbox; their arguments are not changed.

## Setting one up (`accounts.ts`, `lifecycle.ts`)

`account-add` with `accountPod` (`{ folders, engine? }`) records the account at once and sets the pod up in the
background. Its `phase` in the snapshot and the catalog follows:

| Phase | What happens |
| --- | --- |
| `preparing` | The engine (`engine.ts`). Podman missing on a Mac is installed through Homebrew. On a Mac, Podman's machine is created (`podman machine init --now`, a few minutes the first time) or started. Docker Desktop is opened when Docker is not running. |
| `creating` | The container is created, kept running and idle (`sleep infinity`). The first one downloads its image. |
| `installing` | The agent by its own installer, as on any computer: `https://claude.ai/install.sh`, `https://code.kimi.com/kimi-code/install.sh` or `https://antigravity.google/cli/install.sh`, piped to `bash`; then its `--version`. |
| `ready` / `stopped` | The container as last read, at most 30 seconds old. A stopped one, or a stopped engine after a restart, starts with its next chat. |
| `failed` | `detail` says why. `account-pod-retry` sets it up again; a container that disappeared reads as failed too. |

`podEngines` in the management snapshot lists what pods can run with here (`{ engine, installed }`); its
presence is the capability. Podman is chosen unless the phone asked for Docker.

Removing the account removes its container. Its folder, with the chats and the sign-in, stays, as for any account.
New Task offers Kimi Code and Antigravity on a computer with a pod of theirs even when the computer has no `kimi`
or `agy` of its own.

## Running in a pod (`invocation.ts`)

Every agent process of the account goes through `podInvocation`: a chat's run (`../reply/process`), its sign-in
(`../device-management/login.ts`) and its sign-in status (`../agent-accounts/authentication.ts`). It is
`podman exec --interactive --workdir <folder> … granttap-pod-<id> <recipe's executable> <args>`. A chat whose
folder the pod does not see is refused with the folders it does see. Before a run or a sign-in the pod is started
if needed (`readyPod`); while it is set up, or after it failed, the run is refused with the reason. Such a refusal
starts no process and is marked `refused`, so Kimi Code and Antigravity pass its reason on instead of reading it
as the agent's own stop.

Sign-in runs the agent's own login in the pod, as on the computer: `claude auth login`, `kimi login` (a device
login approved on Kimi's page) or `agy login --no-browser` (Google's code, pasted on the phone, goes only to agy's
stdin). A sign-in for one agent's account is
refused for another agent. Sign-in status is Claude Code's `auth status --json` or agy's `login --status` in a
ready pod, and unknown until then; Kimi Code's token file is read in the account's folder on this computer,
even before the pod runs.

Stopping `podman exec` does not stop the process it started in the container (checked 2026-12-12 with Podman
6.2.1). Each run therefore writes its process id to `/run/granttap/<token>.pid` in the container, and `stop`,
called when the engine process exits for any reason, sends it SIGTERM, then SIGKILL after five seconds: a sign-in
waiting for its code ignores SIGTERM.

Tests live in `tests/` (`kimi.test.ts` and `antigravity.test.ts` for those agents) and use a stand-in `podman`
in `GRANTTAP_POD_ENGINE_DIR`, which confines the engine search to that folder, so no real engine, machine or
container is touched. Its `exec --interactive` runs a stand-in agent registered for the executable's path in the
pod (`inPod`) on this computer, with the `--workdir` and `--env` values it was given.

License: this module is distributed under the GrantTap Commercial Source License in the repository-root
[LICENSE](../../../../LICENSE).
