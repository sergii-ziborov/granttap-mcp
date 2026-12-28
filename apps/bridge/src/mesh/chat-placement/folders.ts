/**
 * The repositories in a chat's folder with no Mesh on this computer (`mesh.chat.folders`), and the Mesh made for the
 * one a move names. A Mesh is made when a chat runs in a checkout, so a chat begun in `~/dev` that works on
 * `~/dev/pythilo` had no Pythilo Mesh to go to (2 December 2026). Only the chat's own checkout and checkouts directly
 * in the chat's own folder are offered, and only those are taken.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync, realpathSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { bindSessionRepository, inspectRepository, type RepositoryFacts } from "../catalog";
import { canonicalRepositoryIdentity, projectIdentity, sanitizedRepositoryRemote } from "../identity";
import type { MeshStore } from "../store";

export type ChatFolder = { path: string; name: string };

/** At most this many are listed; a folder is read no further than its first 512 entries. */
export const MAX_CHAT_FOLDERS = 200;
const MAX_ENTRIES = 512;
const run = promisify(execFile);

/** The folder as people read it: the home folder as `~`. */
export function readablePath(path: string, home = homedir()): string {
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** A path with its links followed, as Git names a checkout's root; as given when it cannot be read. */
function real(path: string): string {
  try { return realpathSync(resolve(path)); } catch { return resolve(path); }
}

/** The checkouts directly in `folder`, by name; none when it cannot be read. */
export function checkoutsIn(folder: string): ChatFolder[] {
  let entries: Dirent[] = [];
  try { entries = readdirSync(folder, { withFileTypes: true }).slice(0, MAX_ENTRIES); } catch { return []; }
  return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")
    && existsSync(join(folder, entry.name, ".git")))
    .map((entry) => ({ path: join(folder, entry.name), name: entry.name }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

async function originOf(path: string): Promise<string | undefined> {
  try {
    const { stdout } = await run("git", ["-C", path, "remote", "get-url", "origin"], { timeout: 2_000 });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

type Holder = Pick<MeshStore, "project" | "projectIdForRepository">;

/** Whether this computer already has a Mesh for the repository: one it is bound to, or one made for it. */
function hasMesh(store: Holder, repositoryId: string, computerId: string): boolean {
  return store.projectIdForRepository(repositoryId, computerId) !== undefined
    || store.project(projectIdentity(repositoryId)) !== undefined;
}

/**
 * The checkout the chat works in, by its root, when it works in one: the one it was started in, or for a chat started
 * in a folder of repositories, the one it last changed. One Pythilo chat ran in `~/dev/pythilo` itself and another
 * in a notes folder, so the checkouts beside them held no Pythilo to offer (2 December 2026).
 */
export function ownCheckout(chat: { cwd?: string; worktree?: string },
  inspect: (cwd: string) => RepositoryFacts = inspectRepository): ChatFolder | undefined {
  const at = chat.worktree ?? chat.cwd;
  if (!at || !existsSync(at)) return undefined;
  try {
    const repository = inspect(at);
    if (!repository.worktree) return undefined;
    const path = real(repository.root);
    return { path, name: basename(path) };
  } catch {
    return undefined;
  }
}

/**
 * The chat's own checkout and those in its folder whose repository has no Mesh here, eight read at a time; the
 * chat's own comes first.
 */
export async function foldersWithoutMesh(folder: string, store: Holder, computerId: string,
  origin: (path: string) => Promise<string | undefined> = originOf, own?: ChatFolder): Promise<ChatFolder[]> {
  const beside = checkoutsIn(folder);
  const checkouts = own && !beside.some((item) => real(item.path) === own.path) ? [own, ...beside] : beside;
  const found: ChatFolder[] = [];
  for (let start = 0; start < checkouts.length && found.length < MAX_CHAT_FOLDERS; start += 8) {
    const batch = checkouts.slice(start, start + 8);
    const ids = await Promise.all(batch.map(async (item) => canonicalRepositoryIdentity(await origin(item.path), item.path)));
    batch.forEach((item, index) => { if (!hasMesh(store, ids[index]!, computerId)) found.push(item); });
  }
  return found.slice(0, MAX_CHAT_FOLDERS);
}

/**
 * The Mesh for a checkout directly in the chat's folder, or for the chat's own checkout (`own`, its root): the one its
 * repository has here, else a new one with the checkout bound to it, as a chat run there would have made. Nothing for
 * any other folder.
 */
export function meshForFolder(chatFolder: string, folder: string, store: MeshStore, computerId: string, now = Date.now(),
  inspect: (cwd: string) => RepositoryFacts = inspectRepository, own?: string): string | undefined {
  const path = real(folder);
  const offered = dirname(path) === real(chatFolder) || (own !== undefined && path === real(own));
  if (!offered || !existsSync(join(path, ".git"))) return undefined;
  const repository = inspect(path);
  if (repository.unanswered || real(repository.root) !== path) return undefined;
  const repositoryId = repository.canonicalRepositoryId;
  const projectId = store.projectIdForRepository(repositoryId, computerId) ?? projectIdentity(repositoryId);
  const project = store.project(projectId) ?? { projectId, name: basename(path), repositoryRoot: repository.root,
    canonicalRepositoryId: repositoryId, createdAt: now,
    ...(repository.baseRemote ? { baseRemote: sanitizedRepositoryRemote(repository.baseRemote) } : {}) };
  if (!store.project(projectId)) store.upsertProject(project);
  bindSessionRepository(store, project, repository, computerId, now);
  return projectId;
}
