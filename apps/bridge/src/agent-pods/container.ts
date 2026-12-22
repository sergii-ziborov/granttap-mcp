import { mkdirSync } from "node:fs";
import type { AgentAccount } from "../agent-accounts/registry";
import { accountFolder } from "../agent-accounts/registry";
import { attachmentRoot } from "../reply/payload/attachments";
import { lastLine, PodRefused, runCommand, type EngineRunner } from "./engine";
import { podRecipe } from "./recipes";

/** A pod's container image: Node on Debian, with git and curl, and the agent installed by its own installer. */
export const POD_IMAGE = "docker.io/library/node:22-bookworm";

export type PodAccount = AgentAccount & { pod: NonNullable<AgentAccount["pod"]> };
export type ContainerState = "running" | "stopped" | "missing" | "unknown";

export const podContainerName = (id: string): string => `granttap-pod-${id}`;

/** The account's folder on this computer: `~/.claude-<id>`, `~/.kimi-code-<id>` or `~/.gemini-<id>`. */
export const podAccountFolder = (account: PodAccount): string => accountFolder(account.id, account.agent);

/**
 * Each project folder at its own path, so a chat's folder reads the same inside the pod as on the computer. The
 * account's folder too (Claude Code's transcripts, Kimi Code's sessions), except where the agent cannot be told
 * where its folder is: agy's goes where agy looks, `~/.gemini` (`./recipes`).
 */
export function podMounts(account: PodAccount, attachments = attachmentRoot()): string[] {
  const folder = podAccountFolder(account);
  return [
    "--volume", `${folder}:${podRecipe(account.agent).mountedAt(folder)}`,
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
  const folder = podAccountFolder(account);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  mkdirSync(attachmentRoot(), { recursive: true, mode: 0o700 });
  const created = await run(binary, ["run", "--detach", "--name", podContainerName(account.id),
    "--label", `granttap.pod=${account.id}`, "--restart", "unless-stopped", ...podMounts(account),
    ...podRecipe(account.agent).env(folder).flatMap(value => ["--env", value]),
    "--workdir", account.pod.folders[0]!, POD_IMAGE, "sleep", "infinity"], 30 * 60_000);
  if (!created.ok) throw new PodRefused(`The pod's container could not be created: ${lastLine(created)}`);
}

/**
 * The agent from its own installer, as on any computer; one already there is kept. The container's environment
 * (`./recipes`) is set, so Kimi Code's installer writes its region into the account's folder.
 */
export async function installAgent(binary: string, account: PodAccount, run: EngineRunner = runCommand): Promise<void> {
  const { binary: agent, installer: { script, shell }, name } = podRecipe(account.agent);
  const installed = await run(binary, ["exec", podContainerName(account.id), "bash", "-c",
    `test -x ${agent} || curl -fsSL ${script} | ${shell}`], 15 * 60_000);
  if (!installed.ok) throw new PodRefused(`${name} could not be installed in the pod: ${lastLine(installed)}`);
  const version = await run(binary, ["exec", podContainerName(account.id), agent, "--version"], 60_000);
  if (!version.ok) throw new PodRefused(`${name} does not start in the pod: ${lastLine(version)}`);
}

export async function startContainer(binary: string, account: PodAccount, run: EngineRunner = runCommand): Promise<void> {
  const started = await run(binary, ["start", podContainerName(account.id)], 2 * 60_000);
  if (!started.ok) throw new PodRefused(`The pod could not start: ${lastLine(started)}`);
}

/** The container goes; the account's folder, with its chats and sign-in, stays on the computer. */
export async function removeContainer(binary: string, id: string, run: EngineRunner = runCommand): Promise<boolean> {
  return (await run(binary, ["rm", "--force", podContainerName(id)], 2 * 60_000)).ok;
}
