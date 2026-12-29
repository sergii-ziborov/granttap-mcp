import { lstat, readdir, rm, mkdir, open, unlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { readState, stableVersion } from '../runtime-updates/selection.mjs';
import { configDir } from '../config/runtime/paths';

type Category = { id: string; name: string; bytes: number; reclaimableBytes: number; paths: string[] };
type CacheStatus = { cache: Array<Omit<Category, 'paths'>>; cacheMeasured: boolean };
const exec = promisify(execFile);

async function bytes(path: string): Promise<number> {
  try {
    const s = await lstat(path);
    if (s.isSymbolicLink()) return 0;
    if (!s.isDirectory()) return s.isFile() ? s.size : 0;
    let total = 0;
    for (const name of await readdir(path)) total += await bytes(join(path, name));
    return total;
  } catch { return 0; }
}

/** An installed version never changes, and holds tens of thousands of files: each is measured once. */
const versionBytes = new Map<string, number>();
async function measuredVersion(path: string): Promise<number> {
  const { ino, mtimeMs } = await lstat(path).catch(() => ({ ino: 0, mtimeMs: 0 }));
  const key = `${path}\0${ino}\0${mtimeMs}`;
  const size = versionBytes.get(key) ?? await bytes(path);
  versionBytes.set(key, size);
  return size;
}

/** Only disposable indexes and obsolete immutable runtime packages. Never chats, credentials or projects. */
export async function computerCache(root: string, directory = configDir(), processes?: string): Promise<Category[]> {
  const graph = join(directory, 'repository-graph-cache');
  const graphBytes = await bytes(graph);
  const categories: Category[] = [{ id: 'graph', name: 'Project indexes', bytes: graphBytes, reclaimableBytes: graphBytes, paths: [graph] }];
  const runtimeDirectory = join(directory, 'runtime-updates');
  const state = readState(runtimeDirectory);
  const protectedRoots = [root, state.root, state.previous?.root].filter((v): v is string => typeof v === 'string').map(v => resolve(v));
  // If process inspection is unavailable, retain every runtime rather than guess.
  if (processes == null) {
    try { processes = (await exec('/bin/ps', ['-axo', 'command='], { maxBuffer: 8 * 1024 * 1024, timeout: 3_000 })).stdout; }
    catch { processes = undefined; }
  }
  const runtime: Category = { id: 'runtimes', name: 'Previous MCP downloads', bytes: 0, reclaimableBytes: 0, paths: [] };
  const versions = join(runtimeDirectory, 'versions');
  for (const entry of await readdir(versions, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !stableVersion(entry.name)) continue;
    const path = join(versions, entry.name), packageRoot = join(path, 'node_modules', 'granttap-mcp');
    const size = await measuredVersion(path); runtime.bytes += size;
    if (processes != null && !protectedRoots.includes(resolve(packageRoot)) && !processes.includes(path)) {
      runtime.paths.push(path); runtime.reclaimableBytes += size;
    }
  }
  categories.push(runtime);
  return categories;
}

/** A status request reads cached sizes or starts one shared measurement, with a short wait. */
export function createStatusCache(read = computerCache, waitMs = 1_500) {
  let current: { scope: string; measuredAt: number; value?: CacheStatus; pending?: Promise<void> } | undefined;
  return async (root: string, directory = configDir(), refresh = false): Promise<CacheStatus> => {
    const scope = JSON.stringify([root, directory]);
    if (current?.scope !== scope || refresh) current = { scope, measuredAt: 0 };
    const entry = current;
    if (!entry.pending && (!entry.value || Date.now() - entry.measuredAt >= 60_000)) {
      entry.pending = read(root, directory).then(categories => {
        entry.value = { cache: categories.map(({ paths: _paths, ...category }) => category), cacheMeasured: true };
        entry.measuredAt = Date.now();
      }).catch(() => {}).finally(() => { entry.pending = undefined; });
    }
    if (entry.value) return entry.value;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([entry.pending, new Promise<void>(resolve => { timeout = setTimeout(resolve, waitMs); })]);
      return entry.value ?? { cache: [], cacheMeasured: false };
    } finally { clearTimeout(timeout); }
  };
}

export const computerCacheStatus = createStatusCache();

export async function clearComputerCache(root: string, directory = configDir()): Promise<number> {
  const lockPath = join(directory, 'runtime-updates', 'install.lock');
  await mkdir(join(directory, 'runtime-updates'), { recursive: true, mode: 0o700 });
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch { throw Error('An MCP install or cache cleanup is in progress. Wait for it to finish.'); }
  try { return await removeCaches(root, directory); }
  finally { await lock.close(); await unlink(lockPath); }
}

async function removeCaches(root: string, directory: string): Promise<number> {
  // Re-read selection/process ownership immediately before each deletion.
  const first = await computerCache(root, directory);
  let removed = 0;
  for (const category of first) for (const path of category.paths) {
    const current = await computerCache(root, directory);
    if (!current.some(c => c.paths.includes(path))) continue;
    try {
      if ((await lstat(path)).isSymbolicLink()) continue;
      const size = await bytes(path);
      await rm(path, { recursive: true, force: true }); removed += size;
    } catch { /* A locked cache stays; remaining categories can still be cleared. */ }
  }
  return removed;
}
