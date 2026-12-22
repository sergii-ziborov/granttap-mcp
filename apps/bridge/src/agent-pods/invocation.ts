import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { AgentAccountAuthentication } from "../../../../packages/protocol/schema";
import { podAccountFolder, podContainerName, type PodAccount } from "./container";
import { PodRefused, runCommand, type EngineRunner } from "./engine";
import { podRecipe } from "./recipes";
export { podClaudeArgs } from "./recipes";

const real = (path: string): string => { try { return realpathSync(path); } catch { return resolve(path); } };
const within = (path: string, folder: string): boolean => {
  const inside = relative(real(folder), real(path));
  return inside === "" || (!inside.startsWith("..") && !isAbsolute(inside));
};

/**
 * Whether a chat in `cwd` can run in the pod: only folders it was given are inside, and the account's own where
 * it is mounted at its own path (not agy's, which the pod sees as `~/.gemini`).
 */
export function podSeesFolder(account: PodAccount, cwd: string | undefined): boolean {
  const folder = podAccountFolder(account);
  const own = podRecipe(account.agent).mountedAt(folder) === folder ? [folder] : [];
  return !!cwd && [...account.pod.folders, ...own].some(inside => within(cwd, inside));
}

/** A run's arguments as its agent runs in a pod: Claude Code's permission prompts off, the others' unchanged. */
export const podRunArgs = (account: PodAccount, args: string[]): string[] => podRecipe(account.agent).runArgs(args);

export type PodInvocation = { command: string; args: string[]; env: NodeJS.ProcessEnv; stop: () => void };

/**
 * The agent's `<binary> <args>` inside the pod (`./recipes`), as one engine process GrantTap owns. Stopping that
 * process does not reach into the container, so the run's own process id is kept there and `stop` ends it; call
 * it when the engine process exits, for any reason. Values pass by name (`--env NAME`), never on the command line;
 * only the recipe's own paths (`CLAUDE_CONFIG_DIR`, `KIMI_CODE_HOME`) are written out.
 */
export function podInvocation(binary: string, account: PodAccount, args: string[],
  options: { cwd?: string; env: NodeJS.ProcessEnv; passEnv?: string[] }, run: EngineRunner = runCommand): PodInvocation {
  if (options.cwd && !podSeesFolder(account, options.cwd)) {
    throw new PodRefused(`The pod for ${account.label} sees only ${account.pod.folders.join(", ")}. `
      + "Start this chat in one of those folders, or add a pod that sees this one.");
  }
  const token = randomUUID(), recipe = podRecipe(account.agent);
  const names = [...new Set([...Object.keys(options.env).filter(name => recipe.passed?.test(name)), ...options.passEnv ?? []])]
    .filter(name => options.env[name] != null && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name));
  const container = podContainerName(account.id);
  const execArgs = ["exec", "--interactive", ...(options.cwd ? ["--workdir", real(options.cwd)] : []),
    ...recipe.env(podAccountFolder(account)).flatMap(value => ["--env", value]),
    ...names.flatMap(name => ["--env", name]), container,
    "sh", "-c", `mkdir -p /run/granttap && echo $$ > /run/granttap/${token}.pid && exec "$@"`, "granttap",
    recipe.binary, ...args];
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    void run(binary, ["exec", container, "sh", "-c",
      // A run that ignores the stop, such as a sign-in waiting for its code, is killed five seconds later.
      `p=$(cat /run/granttap/${token}.pid 2>/dev/null) && rm -f /run/granttap/${token}.pid && kill -TERM "$p" 2>/dev/null`
      + ` && for i in 1 2 3 4 5; do kill -0 "$p" 2>/dev/null || exit 0; sleep 1; done; kill -KILL "$p" 2>/dev/null; true`],
    30_000).catch(() => {});
  };
  return { command: binary, args: execArgs, env: options.env, stop };
}

/** A sign-in this computer reads in the account's folder without the pod (Kimi Code's); none for the others. */
export function podSignInOnComputer(account: PodAccount): AgentAccountAuthentication | undefined {
  const check = podRecipe(account.agent).signIn;
  return "onComputer" in check ? check.onComputer(podAccountFolder(account)) : undefined;
}

/**
 * The agent's own status command in the pod, 15 seconds at most (Claude Code's `auth status --json`, agy's
 * `login --status`): its sign-in lives in the account's folder there.
 */
export async function podAuthentication(binary: string, account: PodAccount, env: NodeJS.ProcessEnv,
  run: EngineRunner = runCommand): Promise<AgentAccountAuthentication> {
  const check = podRecipe(account.agent).signIn;
  if ("onComputer" in check) return check.onComputer(podAccountFolder(account));
  const invocation = podInvocation(binary, account, check.inPod, { env }, run);
  try { return check.read(await run(invocation.command, invocation.args, 15_000)); }
  catch { return "unknown"; } finally { invocation.stop(); }
}
