# Agent pods

`index.ts` is the public entry point. A pod is an extra Claude Code account (`../agent-accounts`) whose Claude
Code runs in a Podman or Docker container on the same computer, with its own sign-in: a "Work" subscription
beside a "Home" one, each sealed off from the rest of the computer. Mac and Linux; Windows would first need its
paths translated into the engine's Linux machine.

## What a pod sees

The container (`granttap-pod-<id>`, image `node:22-bookworm`, labelled `granttap.pod=<id>`) mounts only:

- the account's folder `~/.claude-<id>`, where Claude Code keeps its sign-in, settings and transcripts;
- the project folders chosen when the pod was added (1 to 8);
- the folder where a phone message's attachments are staged, read-only.

Each folder is mounted at its own path. A chat's folder, its transcripts and the sign-in therefore read the same
inside and outside the pod, and GrantTap finds a pod's chats where it finds every account's. The rest of the home
folder, GrantTap's keys and pairings, and the computer's environment stay outside. Settings Claude Code reads from
its environment (`CLAUDE_CODE_*`) and the Mesh project's environment pass in by name, never on a command line.

Nobody can approve a tool action live inside a pod, and GrantTap's hooks would point at a runtime the pod cannot
see. So a pod's folder gets no GrantTap hooks or MCP server, and Claude Code runs there with
`--permission-mode bypassPermissions` (and `IS_SANDBOX=1`): the container is the boundary the person chose.

## Setting one up (`accounts.ts`, `lifecycle.ts`)

`account-add` with `accountPod` (`{ folders, engine? }`) records the account at once and sets the pod up in the
background. Its `phase` in the snapshot and the catalog follows:

| Phase | What happens |
| --- | --- |
| `preparing` | The engine (`engine.ts`). Podman missing on a Mac is installed through Homebrew. On a Mac, Podman's machine is created (`podman machine init --now`, a few minutes the first time) or started. Docker Desktop is opened when Docker is not running. |
| `creating` | The container is created, kept running and idle (`sleep infinity`). The first one downloads its image. |
| `installing` | Claude Code by its own installer (`curl -fsSL https://claude.ai/install.sh | bash`), as on any computer. |
| `ready` / `stopped` | The container as last read, at most 30 seconds old. A stopped one, or a stopped engine after a restart, starts with its next chat. |
| `failed` | `detail` says why. `account-pod-retry` sets it up again; a container that disappeared reads as failed too. |

`podEngines` in the management snapshot lists what pods can run with here (`{ engine, installed }`); its
presence is the capability. Podman is chosen unless the phone asked for Docker.

Removing the account removes its container. Its folder, with the chats and the sign-in, stays, as for any account.

## Running in a pod (`invocation.ts`)

Every Claude Code process of the account goes through `podInvocation`: a chat's run (`../reply/process`), its
sign-in (`../device-management/login.ts`) and its sign-in status (`../agent-accounts/authentication.ts`). It is
`podman exec --interactive --workdir <folder> … granttap-pod-<id> /root/.local/bin/claude <args>`. A chat whose
folder the pod does not see is refused with the folders it does see. Before a run or a sign-in the pod is started
if needed (`readyPod`); while it is set up, or after it failed, the run is refused with the reason.

Stopping `podman exec` does not stop the process it started in the container (checked 2026-12-12 with Podman
6.2.1). Each run therefore writes its process id to `/run/granttap/<token>.pid` in the container, and `stop`,
called when the engine process exits for any reason, sends it SIGTERM, then SIGKILL after five seconds: a sign-in
waiting for its code ignores SIGTERM.

Tests live in `tests/` and use a stand-in `podman` in `GRANTTAP_POD_ENGINE_DIR`, which confines the engine
search to that folder, so no real engine, machine or container is touched.

License: this module is distributed under the GrantTap Commercial Source License in the repository-root
[LICENSE](../../../../LICENSE).
