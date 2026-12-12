import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { accountFolder } from "../agent-accounts/registry";
import { POD_CLAUDE, podContainerName, type PodAccount } from "./container";
import { PodRefused, runCommand, type EngineRunner } from "./engine";

/** Settings Claude Code reads from its environment; GrantTap's own and the computer's stay outside the pod. */
const PASSED = /^CLAUDE_CODE_[A-Z0-9_]{1,80}$/;

const real = (path: string): string => { try { return realpathSync(path); } catch { return resolve(path); } };
const within = (path: string, folder: string): boolean => {
  const inside = relative(real(folder), real(path));
  return inside === "" || (!inside.startsWith("..") && !isAbsolute(inside));
};

/** Whether a chat in `cwd` can run in the pod: only folders it was given, and the account's own, are inside. */
export function podSeesFolder(account: PodAccount, cwd: string | undefined): boolean {
  return !!cwd && [...account.pod.folders, accountFolder(account.id)].some(folder => within(cwd, folder));
}

/**
 * In a pod nobody can approve a tool action live, and the container is the boundary the person chose: Claude
 * Code runs with its permission prompts off there, whatever mode the chat asked for.
 */
export function podClaudeArgs(args: string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--permission-mode") { index += 1; continue; }
    kept.push(args[index]!);
  }
  return ["--permission-mode", "bypassPermissions", ...kept];
}

export type PodInvocation = { command: string; args: string[]; env: NodeJS.ProcessEnv; stop: () => void };

/**
 * `claude <args>` inside the pod, as one engine process GrantTap owns. Stopping that process does not reach into
 * the container, so the run's own process id is kept there and `stop` ends it; call it when the engine process
 * exits, for any reason. Values pass by name (`--env NAME`), never on the command line.
 */
export function podInvocation(binary: string, account: PodAccount, args: string[],
  options: { cwd?: string; env: NodeJS.ProcessEnv; passEnv?: string[] }, run: EngineRunner = runCommand): PodInvocation {
  if (options.cwd && !podSeesFolder(account, options.cwd)) {
    throw new PodRefused(`The pod for ${account.label} sees only ${account.pod.folders.join(", ")}. `
      + "Start this chat in one of those folders, or add a pod that sees this one.");
  }
  const token = randomUUID();
  const names = [...new Set([...Object.keys(options.env).filter(name => PASSED.test(name)), ...options.passEnv ?? []])]
    .filter(name => options.env[name] != null && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name));
  const container = podContainerName(account.id);
  const execArgs = ["exec", "--interactive", ...(options.cwd ? ["--workdir", real(options.cwd)] : []),
    "--env", `CLAUDE_CONFIG_DIR=${accountFolder(account.id)}`, "--env", "IS_SANDBOX=1",
    ...names.flatMap(name => ["--env", name]), container,
    "sh", "-c", `mkdir -p /run/granttap && echo $$ > /run/granttap/${token}.pid && exec "$@"`, "granttap",
    POD_CLAUDE, ...args];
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

/** `claude auth status --json` in the pod, 15 seconds at most: its sign-in lives in the account's folder there. */
export async function podAuthentication(binary: string, account: PodAccount, env: NodeJS.ProcessEnv,
  run: EngineRunner = runCommand): Promise<"signed-in" | "signed-out" | "unknown"> {
  const invocation = podInvocation(binary, account, ["auth", "status", "--json"], { env }, run);
  try {
    const result = await run(invocation.command, invocation.args, 15_000);
    const value = JSON.parse(result.stdout) as { loggedIn?: unknown };
    return typeof value.loggedIn === "boolean" ? (value.loggedIn ? "signed-in" : "signed-out") : "unknown";
  } catch { return "unknown"; } finally { invocation.stop(); }
}
