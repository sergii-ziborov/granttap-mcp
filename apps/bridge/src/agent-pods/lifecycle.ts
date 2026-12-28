import type { AgentPod, AgentPodPhase } from "../../../../packages/protocol/schema";
import {
  containerState, createContainer, installAgent, removeContainer, startContainer, type ContainerState, type PodAccount,
} from "./container";
import { engineBinary, PodRefused, prepareEngine } from "./engine";
import { podRecipe } from "./recipes";

type Entry = { phase: AgentPodPhase; detail?: string; pending?: Promise<void> };
/** Setting a pod up, or the reason it failed, while this runtime runs. */
const entries = new Map<string, Entry>();
/** The container's state as last read, for a snapshot that never waits on the engine. */
const observed = new Map<string, { state: ContainerState; at: number }>();
const OBSERVED_TTL_MS = 30_000;

export type PodDeps = {
  prepare: typeof prepareEngine; state: typeof containerState; create: typeof createContainer;
  install: typeof installAgent; start: typeof startContainer;
};
const live: PodDeps = { prepare: prepareEngine, state: containerState, create: createContainer,
  install: installAgent, start: startContainer };

function set(id: string, phase: AgentPodPhase, detail?: string): void {
  const entry = entries.get(id) ?? { phase };
  Object.assign(entry, { phase, detail });
  entries.set(id, entry);
}

/**
 * Sets the pod up in the background: the engine (installed and started when needed), the container, then the
 * account's agent by its own installer. A pod already set up is only started. Its phase says where it is or why
 * it failed.
 */
export function setUpPod(account: PodAccount, deps: PodDeps = live): Promise<void> {
  const current = entries.get(account.id);
  if (current?.pending) return current.pending;
  set(account.id, "preparing", "Preparing the container engine.");
  const entry = entries.get(account.id)!;
  entry.pending = (async () => {
    const binary = await deps.prepare(account.pod.engine, detail => set(account.id, "preparing", detail));
    const state = await deps.state(binary, account);
    if (state === "missing") {
      set(account.id, "creating", "Creating the pod's container. The first one downloads its image.");
      await deps.create(binary, account);
    } else if (state === "stopped") await deps.start(binary, account);
    set(account.id, "installing", `Installing ${podRecipe(account.agent).name} in the pod.`);
    await deps.install(binary, account);
    observed.set(account.id, { state: "running", at: Date.now() });
    set(account.id, "ready");
  })().catch(error => set(account.id, "failed", (error instanceof Error ? error.message : String(error)).slice(0, 512)))
    .finally(() => { entry.pending = undefined; });
  return entry.pending;
}

/**
 * Before a run: the pod's container running, its engine started when needed. Refuses with the reason when the
 * pod is still being set up, failed, or its container is gone.
 */
export async function readyPod(account: PodAccount, deps: PodDeps = live): Promise<string> {
  const entry = entries.get(account.id);
  if (entry?.pending) throw new PodRefused(`The pod for ${account.label} is still being set up. Try again when it is ready.`);
  if (entry?.phase === "failed") throw new PodRefused(`The pod for ${account.label} could not be set up: ${entry.detail ?? ""}`.trim());
  let binary = engineBinary(account.pod.engine);
  let state: ContainerState = binary ? await deps.state(binary, account) : "unknown";
  if (state === "unknown") {
    binary = await deps.prepare(account.pod.engine, () => {});
    state = await deps.state(binary, account);
  }
  if (state === "missing" || !binary) {
    throw new PodRefused(`The pod for ${account.label} has no container any more. Set it up again from Devices.`);
  }
  if (state === "stopped") await deps.start(binary, account);
  observed.set(account.id, { state: "running", at: Date.now() });
  return binary;
}

function refreshObserved(account: PodAccount, deps: PodDeps): void {
  const binary = engineBinary(account.pod.engine);
  observed.set(account.id, { state: observed.get(account.id)?.state ?? "unknown", at: Date.now() });
  if (!binary) return;
  void deps.state(binary, account).then(state => observed.set(account.id, { state, at: Date.now() }), () => {});
}

/** The pod as the phone sees it, without waiting: setup in progress or failed, else its container as last read. */
export function podStatus(account: PodAccount, deps: PodDeps = live, now = Date.now()): AgentPod {
  const base = { engine: account.pod.engine, folders: account.pod.folders };
  const entry = entries.get(account.id);
  if (entry && entry.phase !== "ready") return { ...base, phase: entry.phase, ...(entry.detail ? { detail: entry.detail } : {}) };
  const seen = observed.get(account.id);
  if (!seen || now - seen.at >= OBSERVED_TTL_MS) refreshObserved(account, deps);
  const state = observed.get(account.id)?.state ?? "unknown";
  if (state === "missing") return { ...base, phase: "failed", detail: "The pod's container is gone. Set it up again." };
  // A stopped engine (a Mac after a restart) cannot be asked: the pod starts with its next chat either way.
  return state === "running" ? { ...base, phase: "ready" } : { ...base, phase: "stopped", detail: "Starts with its next chat." };
}

/** The container goes with the account; the account's folder stays. */
export async function removePod(account: PodAccount): Promise<boolean> {
  entries.delete(account.id);
  observed.delete(account.id);
  const binary = engineBinary(account.pod.engine);
  return binary ? removeContainer(binary, account.id) : false;
}

/** For tests: forget every pod's setup and observed state. */
export function resetPodLifecycle(): void { entries.clear(); observed.clear(); }
