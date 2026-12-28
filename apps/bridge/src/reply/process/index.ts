import type { ChildProcess } from "node:child_process";
import { delimiter, dirname } from 'node:path';
import { realpathSync } from 'node:fs';
import { isSignInFailure, providerAgent, providerSignIns, providerSignInFailure, providerExitFailure } from './auth-failure';
import { computerId } from "../../mesh/identity/computer";
import { inspectRepository } from "../../mesh/catalog";
import { localMeshStore } from "../../mesh/local-remote/local";
import { environmentProcessEnv, loadEnvironment } from "../../mesh/context/env";
import type { ReplyResult } from "../payload/types";
import type { RunParser } from "../survival";
import type { SurvivableRun } from "../survival/run";
import { abortPrelaunches, STOPPED_ERROR } from "../prelaunch";
import { launchProvider } from "../prelaunch/provider";
import { watchRunProcess, type RunWatch } from "../run-watch";
import { noteProviderRunEnded } from "../../background-continuation/detect";
import type { OpenClaudeRun } from "../open-run";
import { withBackgroundCeiling } from "../background-wait/ceiling";
import { accountName, claudeAccountEnvironment, type AgentAccount } from "../../agent-accounts";
import { codexEnvironment } from "../../providers/codex-bin";
import { toolOf } from "../../tools/launch";
import { podInvocation, podRunArgs, readyPod, type PodInvocation } from "../../agent-pods";
function projectEnvForCwd(cwd?: string): NodeJS.ProcessEnv {
  if (!cwd) return {};
  try {
    const repository = inspectRepository(cwd);
    const projectId = localMeshStore().projectIdForRepository(
      repository.canonicalRepositoryId, computerId(),
    );
    return projectId ? environmentProcessEnv(loadEnvironment(projectId)) : {};
  } catch {
    return {};
  }
}

/**
 * A chat started from the phone is not the monitor, whatever the monitor's environment says. Claude Code
 * keeps the run alive for the background agents its turn leaves for two hours, not ten minutes
 * (`../background-wait`); other providers ignore that setting.
 */
export function providerProcessEnvironment(cwd?: string, account?: AgentAccount): NodeJS.ProcessEnv {
  const { GRANTTAP_MONITOR_PRIMARY: _monitorOnly, ...inherited } = process.env;
  // A chat of an extra Claude Code account runs in that account's folder.
  const env = claudeAccountEnvironment(withBackgroundCeiling({ ...inherited, GRANTTAP_DELIVERY: "1", ...projectEnvForCwd(cwd) }),
    account);
  const nodeDirectory = dirname(process.execPath);
  env.PATH = [nodeDirectory, ...(env.PATH ?? '').split(delimiter)
    .filter(part => part && part !== nodeDirectory)].join(delimiter);
  return env;
}

/**
 * Deliveries still running, by the chat they run for, so a pause from the
 * phone can stop the one in flight instead of letting it finish unseen.
 */
const running = new Map<string, Set<ChildProcess>>();

/** Only children actually launched by this GrantTap process, never other desktop tasks. */
export function ownedProviderProcesses(command: string | undefined): ChildProcess[] {
  if (!command) return [];
  const real = (path: string) => { try { return realpathSync(path); } catch { return path; } };
  const expected = real(command);
  return [...new Set([...running.values()].flatMap(set => [...set]))]
    .filter(child => child.exitCode == null && real(toolOf(child)) === expected);
}

/** GrantTap's own runs in an extra Claude Code account, still going. */
export function ownedAccountProcesses(accountId: string): number {
  return [...new Set([...running.values()].flatMap(set => [...set]))]
    .filter(child => child.exitCode == null && (child as Owned).granttapAccount === accountId).length;
}

export { STOPPED_ERROR };

export function trackProviderProcess(key: string, child: ChildProcess): () => void {
  const set = running.get(key) ?? new Set<ChildProcess>();
  set.add(child);
  running.set(key, set);
  return () => {
    set.delete(child);
    if (set.size === 0) running.delete(key);
  };
}

export function signalOwnedProcess(child: ChildProcess, signal: NodeJS.Signals): boolean {
  if (process.platform !== "win32" && child.pid && child.pid > 0) {
    try {
      // POSIX detached children lead a new process group. Signal descendants
      // as well as the provider CLI, without touching the monitor's group.
      process.kill(-child.pid, signal);
      return true;
    } catch {
      // The group may already have exited; fall back to the direct child.
    }
  }
  return child.kill(signal);
}

/** Request a stop for owned child processes; count signals accepted, not exits. */
export function abortProcesses(key: string): number {
  const set = running.get(key);
  let stopped = abortPrelaunches(key);
  for (const child of set ?? []) {
    if (signalOwnedProcess(child, "SIGTERM")) {
      (child as ChildProcess & { granttapStopped?: boolean }).granttapStopped = true;
      stopped += 1;
    }
  }
  return stopped;
}

/**
 * A restart from the phone: SIGTERM to every run under `key`, then SIGKILL to those still alive after `graceMs`,
 * for a run that hangs and ignores the stop. Resolves with how many runs were stopped and how many needed killing.
 */
export async function forceStopProcesses(key: string, graceMs = 5_000): Promise<{ stopped: number; killed: number }> {
  const children = [...running.get(key) ?? []];
  const stopped = abortProcesses(key);
  if (!children.length) return { stopped, killed: 0 };
  const alive = () => children.filter(child => child.exitCode === null && child.signalCode === null);
  for (let waited = 0; waited < graceMs && alive().length; waited += 250) await new Promise(done => setTimeout(done, 250));
  let killed = 0;
  for (const child of alive()) if (signalOwnedProcess(child, "SIGKILL")) killed += 1;
  return { stopped, killed };
}

type Owned = ChildProcess & { granttapStopped?: boolean; granttapYielded?: string; granttapAccount?: string };

/**
 * Stops the runs under `keys` so a waiting message can have chat `sessionId`: the turn has ended and only
 * the background work it left keeps them going (`../background-wait`). The turn's answer is already in
 * the chat's history, so the run ends without one of its own. Counts signals accepted.
 */
export function yieldRun(keys: string[], sessionId: string): number {
  let stopped = 0;
  for (const child of keys.flatMap(key => [...running.get(key) ?? []])) {
    if (signalOwnedProcess(child, "SIGTERM")) { (child as Owned).granttapYielded = sessionId; stopped += 1; }
  }
  return stopped;
}

/** The outcome of a run stopped for a waiting message: answered through the chat's history. */
export function yieldedResult(child: ChildProcess): ReplyResult | undefined {
  const sessionId = (child as Owned).granttapYielded;
  return sessionId ? { ok: true, text: "", sessionId, delivery: "native" } : undefined;
}

export function runningProcessCount(key: string): number {
  return running.get(key)?.size ?? 0;
}

export type ProviderAdmission = {
  confirmed: (stdout: string) => boolean;
  onConfirmed?: () => void;
  onOutput?: (chunk: string) => void;
  captureOutput?: boolean;
} & ({ withinMs: number; timeoutMessage: string } | { withinMs?: undefined; timeoutMessage?: undefined });

/** How often a run's output files are read while it runs. */
const OUTPUT_POLL_MS = 100;

type Watched = {
  command: string; child: ChildProcess; run?: SurvivableRun; timeoutMs: number; parse: (stdout: string) => ReplyResult;
  stdin?: string; key?: string; admission?: ProviderAdmission; account?: AgentAccount;
  open?: OpenClaudeRun;
};

/**
 * Where a run's sign-in outcome is noted: the provider's default sign-in. A run in an extra account says nothing
 * about it; that account's own status is read from its agent.
 */
const signInsOf = (watched: Watched) => watched.account ? { refused() {}, accepted() {} } : providerSignIns;
/**
 * A sign-in refusal of an extra account's run names that account, so the person signs in the right one, and
 * says where: Sign in, from the phone, for every account (an Antigravity pod has no agy to open on the computer).
 */
const signInWords = (error: string, { account }: Watched) => {
  if (!account || !isSignInFailure(error)) return error;
  const name = accountName(account);
  return `Sign-in required for ${name}. Tap Sign in in this chat, or open Devices, choose this computer, then Sign in `
    + `for ${name}. This message has not been submitted to the agent.`;
};

export async function runProcess(
  command: string,
  args: string[],
  cwd: string | undefined,
  timeoutMs: number,
  parse: (stdout: string) => ReplyResult,
  stdin?: string,
  key?: string,
  admission?: ProviderAdmission,
  /** A chat's run, written to files in its own folder so a newer monitor can take it over (`../survival`). */
  /** `open`: a Claude run that takes its prompt, and later messages, through its input (`../open-run`). */
  survive?: { parser: RunParser; open?: OpenClaudeRun },
  /** The extra account the chat belongs to (`../../agent-accounts`); none for the default sign-in. */
  account?: AgentAccount,
): Promise<ReplyResult> {
  // A delivery is itself a prompt submission; the prompt hook must not
  // hand a background run the journal kept for the live session.
  const baseEnv = providerProcessEnvironment(cwd, account);
  const env = survive?.parser.kind === "codex" ? codexEnvironment(baseEnv) : baseEnv;
  let inPod: PodInvocation | undefined;
  if (account?.pod) {
    // The account's agent runs in its pod (`../../agent-pods`), started first when it is not running.
    try {
      const pod = { ...account, pod: account.pod };
      inPod = podInvocation(await readyPod(pod), pod, podRunArgs(pod, args), { cwd, env,
        passEnv: Object.keys(projectEnvForCwd(cwd)) });
    } catch (error) { return { ok: false, error: (error as Error).message.slice(0, 1_000), refused: true }; }
  }
  try {
    const { result } = await launchProvider<ReplyResult>({ command: inPod?.command ?? command, args: inPod?.args ?? args,
      key, stdin, openInput: !!survive?.open, timeoutMs, parser: survive?.parser, admission: !!admission, options: {
        cwd, env, detached: process.platform !== "win32",
      } }, (child, run) => {
      // Stopping the engine's process does not reach into the pod; its own stop does, however the run ends.
      if (inPod) child.once("exit", inPod.stop);
      return new Promise(resolve => watchProvider({ command, child, run, timeoutMs, parse, stdin, key, admission, account,
        open: survive?.open }, resolve));
    });
    return result;
  } catch (error) {
    const reason = (error as Error).message;
    return { ok: false, error: reason === STOPPED_ERROR ? reason : `${command} did not start: ${reason}` };
  }
}

function watchProvider(watched: Watched, resolve: (result: ReplyResult) => void): void {
  const { command, child, run, timeoutMs, admission, open } = watched;
  if (watched.account) (child as Owned).granttapAccount = watched.account.id;
  const tracked = [...new Set([watched.key, open?.sessionId])].flatMap(key => key ? [trackProviderProcess(key, child)] : []);
  // Lets a runtime update stop waiting for this run if its process goes without its end being seen here.
  const watch = watchRunProcess(child.pid);
  const state = { stdout: "", stderr: "", done: false, admissionReported: false };
  const finish = (result: ReplyResult): void => {
    if (state.done) return;
    state.done = true;
    clearTimeout(timer);
    clearTimeout(startupTimer);
    clearInterval(poll);
    for (const untrack of tracked) untrack();
    watch.release();
    open?.ended((child as Owned).granttapStopped ? { ok: false, error: STOPPED_ERROR } : undefined);
    const answer = !result.ok && admission?.confirmed(state.stdout) ? { ...result, delivery: 'native' as const } : result;
    const ended = () => noteProviderRunEnded({ key: watched.key, stderr: state.stderr, result: answer });
    if (!run) { ended(); resolve(answer); return; }
    // A run another monitor delivers is handed over: this one sends nothing for it, and continues nothing.
    run.ended({ code: child.exitCode, signal: child.signalCode }, owned => {
      if (owned) ended();
      resolve(owned ? answer : { ok: true, text: '', delivery: 'handed-over' });
    });
  };
  const timer = setTimeout(() => {
    if (state.done) return;
    signalOwnedProcess(child, "SIGKILL");
    finish({ ok: false, error: `${command} did not respond within ${Math.round(timeoutMs / 1000)}s.` });
  }, timeoutMs);
  const startupTimer = admission?.withinMs != null ? setTimeout(() => {
    if (state.done || admission.confirmed(state.stdout)) return;
    signalOwnedProcess(child, "SIGKILL");
    finish({ ok: false, error: admission.timeoutMessage });
  }, admission.withinMs) : undefined;
  const output = providerOutput(watched, state, finish, () => clearTimeout(startupTimer), watch);
  const poll = run ? setInterval(output.readFiles, OUTPUT_POLL_MS) : undefined;
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on("data", output.stdout);
  child.stderr?.on("data", output.stderr);
  child.on("error", (error) => finish({ ok: false, error: `${command}: ${error.message}` }));
  child.on("exit", () => watch.exited());
  child.on("close", (code) => {
    output.readFiles();
    if (!state.done) finish(closedResult(watched, state, code));
  });
  if (open) {
    open.onMessage = () => { timer.refresh(); };
    open.started(child.stdin);
  } else if (watched.stdin != null && !run) {
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      // A CLI can finish with a valid result before it reads the whole prompt.
      // Its closed pipe must not become an uncaught exception in the bridge.
      if (error.code !== "EPIPE") finish({ ok: false, error: `${command}: ${error.message}` });
    });
    child.stdin?.end(watched.stdin);
  }
}

/** What the provider writes, read from its pipes or, for a survivable run, from its files. */
function providerOutput(watched: Watched, state: { stdout: string; stderr: string; done: boolean; admissionReported: boolean },
  finish: (result: ReplyResult) => void, admitted: () => void, watch: RunWatch) {
  const { command, child, run, admission } = watched;
  const stdout = (chunk: string) => {
    if (watched.open) state.stdout = watched.open.take(chunk);
    else if (admission?.captureOutput !== false) state.stdout += chunk;
    watch.output();
    try { admission?.onOutput?.(chunk); }
    catch {
      signalOwnedProcess(child, "SIGTERM");
      finish({ ok: false, error: "Provider activity could not be recorded safely.", delivery: "native" });
      return;
    }
    if (state.done || state.admissionReported || !admission?.confirmed(state.stdout)) return;
    state.admissionReported = true;
    admitted();
    run?.admit();
    try { admission.onConfirmed?.(); }
    catch {
      signalOwnedProcess(child, "SIGTERM");
      finish({ ok: false, error: "Provider activity could not be recorded safely.", delivery: "native" });
    }
  };
  const stderr = (chunk: string) => {
    state.stderr = admission?.captureOutput === false ? (state.stderr + chunk).slice(-16_384) : state.stderr + chunk;
    watch.output();
    if (state.done || (admission && admission.confirmed(state.stdout))) return;
    const error = providerSignInFailure(command, state.stderr);
    if (!error) return;
    signInsOf(watched).refused(providerAgent(command));
    signalOwnedProcess(child, 'SIGKILL');
    finish({ ok: false, error: signInWords(error, watched) });
  };
  const readFiles = () => {
    if (!run || state.done) return;
    const read = run.read();
    if (read.stdout) stdout(read.stdout);
    if (read.stderr) stderr(read.stderr);
  };
  return { stdout, stderr, readFiles };
}

/** The run's own answer came before a message handed to it later, and was no error. */
function answeredEarlier({ open }: Watched, stdout: string): boolean {
  try { return !!open?.answered && (JSON.parse(stdout) as { is_error?: boolean }).is_error !== true; } catch { return false; }
}

/** The answer of a provider process that exited by itself, was stopped from the phone, or for a waiting message. */
function closedResult(watched: Watched, state: { stdout: string; stderr: string }, code: number | null): ReplyResult {
  const { command, child } = watched;
  if ((child as Owned).granttapStopped) return { ok: false, error: STOPPED_ERROR };
  const yielded = yieldedResult(child);
  if (yielded) return yielded;
  // A process that answered its own turn and failed in a later one has still answered it.
  if (code !== 0 && !answeredEarlier(watched, state.stdout)) {
    const error = providerExitFailure(command, state.stderr, state.stdout, code);
    if (isSignInFailure(error)) signInsOf(watched).refused(providerAgent(command));
    return { ok: false, error: signInWords(error, watched) };
  }
  signInsOf(watched).accepted(providerAgent(command));
  try {
    return watched.parse(state.stdout);
  } catch (error) {
    return { ok: false, error: `${command} returned an unreadable result: ${
      error instanceof Error ? error.message : String(error)
    }` };
  }
}
