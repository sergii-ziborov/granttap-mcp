import type { SessionInfo } from "../../../../../../packages/protocol/schema";
import { sessionEditedWorktrees } from "../../../sessions/support/repository-checkout/edit-worktrees";
import { readFolderPresence, type FolderPresence } from '../folder-presence';
import { inspectRepositoryAsync, inspectWorkingTreeAsync } from '../repository-inspection';
import { inspectRepository, hasUncommittedWork, type RepositoryFacts } from '..';

type Readers = { repository: (cwd: string) => Promise<RepositoryFacts>;
  workingTree: (cwd: string) => Promise<boolean | undefined>; now: () => number };
export type CatalogInspection = { repository: (cwd: string) => RepositoryFacts;
  workingTree: (cwd: string) => boolean | undefined;
  /** Which of the folders this computer offers in its Meshes are still there. */
  folders?: FolderPresence };
/** Uncommitted work of a checkout no recent chat works in is looked at this often. */
const SETTLED_STATUS_MS = 2 * 60_000;
/** A chat counts as recent for this long after its last activity. */
const RECENT_CHAT_MS = 10 * 60_000;
type Observation = { facts: RepositoryFacts; observedAt: number; expiresAt: number };

/** Observation only. Explicit Git and transfer operations continue to inspect native state freshly. */
export function createMonitorInspection(readers: Readers = {
  repository: inspectRepositoryAsync, workingTree: inspectWorkingTreeAsync, now: Date.now,
}) {
  const metadata = new Map<string, Observation>();
  const pending = new Map<string, Promise<RepositoryFacts>>();
  const statuses = new Map<string, { dirty: boolean | undefined; observedAt: number }>();
  let admitted = new Set<string>();
  const workingTree = async (root: string, reuse: boolean): Promise<boolean | undefined> => {
    const known = statuses.get(root), at = readers.now();
    if (reuse && known && at >= known.observedAt && at - known.observedAt < SETTLED_STATUS_MS) return known.dirty;
    const dirty = await readers.workingTree(root);
    statuses.delete(root);
    if (statuses.size >= 512) statuses.delete(statuses.keys().next().value!);
    statuses.set(root, { dirty, observedAt: at });
    return dirty;
  };
  const repository = (cwd: string, force: boolean): Promise<RepositoryFacts> => {
    const cached = metadata.get(cwd);
    if (!force && cached && readers.now() >= cached.observedAt && readers.now() < cached.expiresAt) return Promise.resolve(cached.facts);
    const active = pending.get(cwd);
    if (!force && active) return active;
    const next = readers.repository(cwd).then(facts => {
      const observed = Object.freeze({ ...facts }), now = readers.now();
      if (pending.get(cwd) === next && admitted.has(cwd) && (metadata.has(cwd) || metadata.size < 512)) {
        metadata.set(cwd, { facts: observed, observedAt: now, expiresAt: now + (facts.worktree && !facts.unanswered ? 30_000 : 5_000) });
      }
      return observed;
    }).finally(() => { if (pending.get(cwd) === next) pending.delete(cwd); });
    pending.set(cwd, next);
    return next;
  };
  /** `settled` names the directories only finished chats use; their uncommitted work may be two minutes old. */
  return async (directories: string[], force = false, settled?: ReadonlySet<string>): Promise<CatalogInspection> => {
    admitted = new Set(directories);
    for (const cwd of metadata.keys()) if (!admitted.has(cwd)) metadata.delete(cwd);
    const facts = new Map(await Promise.all([...admitted].map(async cwd => [cwd, await repository(cwd, force)] as const)));
    const roots = new Set([...facts.values()].flatMap(value => value.worktree ? [value.worktree] : []));
    const watched = new Set([...facts].flatMap(([cwd, value]) => value.worktree && !settled?.has(cwd) ? [value.worktree] : []));
    const workingTrees = new Map(await Promise.all([...roots].map(async root =>
      [root, await workingTree(root, !force && !watched.has(root))] as const)));
    const values = new Map([...facts].map(([cwd, value]) => [cwd, { repository: value,
      workingTree: value.worktree ? workingTrees.get(value.worktree) : undefined }] as const));
    for (const value of [...values.values()]) {
      if (value.repository.worktree && !values.has(value.repository.worktree)) values.set(value.repository.worktree, value);
    }
    return { repository: cwd => values.get(cwd)?.repository ?? inspectRepository(cwd),
      workingTree: cwd => values.has(cwd) ? values.get(cwd)!.workingTree : hasUncommittedWork(cwd) };
  };
}

export const prepareMonitorInspection = createMonitorInspection();

/** `offered` are the folders this computer's Meshes offer, whether or not a chat still works there. */
export async function prepareMonitorSessionInspection(sessions: SessionInfo[], force = false,
  offered: readonly string[] = []): Promise<CatalogInspection> {
  const { paths, settled } = inspectedDirectories(sessions);
  const [inspection, folders] = await Promise.all([
    prepareMonitorInspection(paths, force, settled), readFolderPresence(offered)]);
  return { ...inspection, folders };
}

/** Every directory the chats use, and those used only by chats that finished a while ago. */
export function inspectedDirectories(sessions: SessionInfo[], now = Date.now()) {
  const settled = new Set<string>(), watched = new Set<string>();
  for (const session of sessions) {
    const quiet = session.state === "idle" && !session.backgroundTasks && now - session.lastActivityAt > RECENT_CHAT_MS;
    for (const path of [session.worktree, session.cwd, ...sessionEditedWorktrees(session)]) {
      if (path) (quiet ? settled : watched).add(path);
    }
  }
  for (const path of watched) settled.delete(path);
  return { paths: [...watched, ...settled], settled };
}
