import { mkdirSync } from "node:fs";
import type { AgentAccount } from "../agent-accounts/registry";
import { accountFolder } from "../agent-accounts/registry";
import { attachmentRoot } from "../reply/payload/attachments";
import { INSTALLERS } from "../tools/installer";
import { lastLine, PodRefused, runCommand, type EngineRunner } from "./engine";

/** A pod's container image: Node on Debian, with git and curl, and the agent installed by its own installer. */
export const POD_IMAGE = "docker.io/library/node:22-bookworm";
/** Where Claude Code's own installer puts it for the container's root user. */
export const POD_CLAUDE = "/root/.local/bin/claude";

export type PodAccount = AgentAccount & { pod: NonNullable<AgentAccount["pod"]> };
export type ContainerState = "running" | "stopped" | "missing" | "unknown";

export const podContainerName = (id: string): string => `granttap-pod-${id}`;

/**
 * Each folder at its own path, so a chat's folder, Claude Code's transcripts and the account's sign-in read the
 * same inside the pod as on the computer: GrantTap finds its chats where it finds every account's.
 */
export function podMounts(account: PodAccount, attachments = attachmentRoot()): string[] {
  const folder = accountFolder(account.id);
  return [
    "--volume", `${folder}:${folder}`,
    ...account.pod.folders.flatMap(path => ["--volume", `${path}:${path}`]),
    // A phone message's attachments are staged here and read in place; the pod cannot change them.
    "--volume", `${attachments}:${attachments}:ro`,
  ];
}

export async function containerState(binary: string, account: PodAccount,
  run: EngineRunner = runCommand): Promise<ContainerState> {
  const inspected = await run(binary, ["container", "inspect", "--format", "{{.State.Running}}", podContainerName(account.id)], 30_000);
  if (inspected.ok) return inspected.stdout.trim() === "true" ? "running" : "stopped";
  return /no such|not found|no container/i.test(inspected.stderr) ? "missing" : "unknown";
}

/** Creates the pod's container, kept running and idle; chats run in it one process each. */
export async function createContainer(binary: string, account: PodAccount, run: EngineRunner = runCommand): Promise<void> {
  mkdirSync(accountFolder(account.id), { recursive: true, mode: 0o700 });
  mkdirSync(attachmentRoot(), { recursive: true, mode: 0o700 });
  const created = await run(binary, ["run", "--detach", "--name", podContainerName(account.id),
    "--label", `granttap.pod=${account.id}`, "--restart", "unless-stopped", ...podMounts(account),
    "--env", `CLAUDE_CONFIG_DIR=${accountFolder(account.id)}`, "--env", "IS_SANDBOX=1",
    "--workdir", account.pod.folders[0]!, POD_IMAGE, "sleep", "infinity"], 30 * 60_000);
  if (!created.ok) throw new PodRefused(`The pod's container could not be created: ${lastLine(created)}`);
}

/** Claude Code from its own installer, as on any computer; one already there is kept. */
export async function installAgent(binary: string, account: PodAccount, run: EngineRunner = runCommand): Promise<void> {
  const { script, shell } = INSTALLERS.claude;
  const installed = await run(binary, ["exec", podContainerName(account.id), "bash", "-c",
    `test -x ${POD_CLAUDE} || curl -fsSL ${script} | ${shell}`], 15 * 60_000);
  if (!installed.ok) throw new PodRefused(`Claude Code could not be installed in the pod: ${lastLine(installed)}`);
  const version = await run(binary, ["exec", podContainerName(account.id), POD_CLAUDE, "--version"], 60_000);
  if (!version.ok) throw new PodRefused(`Claude Code does not start in the pod: ${lastLine(version)}`);
}

export async function startContainer(binary: string, account: PodAccount, run: EngineRunner = runCommand): Promise<void> {
  const started = await run(binary, ["start", podContainerName(account.id)], 2 * 60_000);
  if (!started.ok) throw new PodRefused(`The pod could not start: ${lastLine(started)}`);
}

/** The container goes; the account's folder, with its chats and sign-in, stays on the computer. */
export async function removeContainer(binary: string, id: string, run: EngineRunner = runCommand): Promise<boolean> {
  return (await run(binary, ["rm", "--force", podContainerName(id)], 2 * 60_000)).ok;
}
