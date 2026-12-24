import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { readStoreState, type StoreLoad } from "../../mesh/store/state";
import { configDir } from "./paths";

/** Every write moves a new file into place, so inode, size and change time name one version of it. */
function version(path: string): string {
  try {
    const { ino, size, mtimeNs, ctimeNs } = lstatSync(path, { bigint: true });
    return `${ino}:${size}:${mtimeNs}:${ctimeNs}`;
  } catch { return "none"; }
}

let held: { path: string; version: string; loaded: StoreLoad } | undefined;

/**
 * The Mesh store as the file has it now, parsed once per version and only ever read here. The chat list asks for
 * the approval level of every chat, and each question parsed the whole store: gigabytes a minute on a busy Mac.
 * The version is taken before the file is read, so a write in between is seen by the next question. The former
 * computer names beside the store decide how it is read, so they count too.
 */
function currentStore(path: string): StoreLoad {
  const now = `${version(path)}|${version(join(dirname(path), "computer.json"))}`;
  if (held?.path !== path || held.version !== now) held = { path, version: now, loaded: readStoreState(path) };
  return held.loaded;
}

/** The Mesh project a chat belongs to; undefined for a chat outside any, null when it cannot be told safely. */
export function projectIdForSession(sessionId: string | null | undefined): string | null | undefined {
  if (!sessionId) return undefined;
  try {
    const loaded = currentStore(join(configDir(), "project-mesh.json"));
    if (loaded.status !== "ok" && loaded.status !== "missing") return null;
    const state = loaded.state;
    const executions = state.executions.filter((item) => item.sessionId === sessionId);
    if (executions.length === 0) return undefined;
    const routes = executions.map((execution) => {
      const matches = state.tasks.filter((item) => item.taskId === execution.taskId);
      const projectId = matches.length === 1 ? matches[0]!.projectId : undefined;
      return projectId ? JSON.stringify([
        projectId, execution.provider, execution.computerId, execution.workspace, execution.sessionId,
      ]) : null;
    });
    if (routes.some((route) => route == null) || new Set(routes).size !== 1) return null;
    return state.tasks.find((item) => item.taskId === executions[0]!.taskId)?.projectId ?? null;
  } catch {
    return null;
  }
}
