import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import type { SessionsStatus } from '../../../../packages/protocol/schema';
import { presentableTitle } from '../sessions/support/activity-helpers';
import { latestRequest } from './latest-requests';

export type TaskActivitySnapshot = {version: 1; keyId: string; machine: string; taskCount: number;
  /** How many of `taskCount` are working now; phones before build 376 ignore it. */
  working: number;
  generatedAt: number; rows: {id: string; title: string; preview: string; state: string; lastActivityAt: number}[]};

/** Working Tasks first, then those waiting for the person, then the rest, as the phone's list sections them. */
const RANK: Record<string, number> = {working: 0, waiting: 1, idle: 2};

function text(value: string | undefined, bytes: number): string {
  let result = '';
  for (const point of (value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()) {
    if (Buffer.byteLength(result + point) > bytes) break;
    result += point;
  }
  return result;
}

/** The chat's folder, never the home folder, whose name is the person's own. */
function folderName(cwd: string | undefined): string {
  const parts = (cwd ?? '').split(/[\\/]/).filter(Boolean);
  const home = homedir().split(/[\\/]/).filter(Boolean);
  return parts.length > home.length || parts.some((part, index) => part !== home[index]) ? parts.pop() ?? '' : '';
}

/** The root catalog already owns child exclusion. Executions of one Task share one row. */
export function taskActivitySnapshot(catalog: SessionsStatus,
  options: {keyId: string; previews: boolean}): TaskActivitySnapshot {
  const tasks = new Map<string, SessionsStatus['sessions'][number]>();
  for (const session of catalog.sessions) {
    const key = session.projectId && session.taskId
      ? `${session.projectId}\0${session.taskId}` : session.sessionId;
    if ((tasks.get(key)?.lastActivityAt ?? -Infinity) < session.lastActivityAt) tasks.set(key, session);
  }
  const sorted = [...tasks].sort(([a, left], [b, right]) => (RANK[left.state] ?? 3) - (RANK[right.state] ?? 3)
    || right.lastActivityAt - left.lastActivityAt || a.localeCompare(b));
  return {version: 1, keyId: options.keyId, machine: options.previews ? text(catalog.machine, 128) : 'GrantTap',
    taskCount: tasks.size, working: [...tasks.values()].filter(item => item.state === 'working').length,
    generatedAt: catalog.generatedAt,
    rows: options.previews ? sorted.slice(0, 2).map(([id, item]) => ({
      id: createHash('sha256').update(id).digest('hex').slice(0, 24),
      // A chat reads as the list names it, by the person's latest request; a Mesh Task by its own name.
      // Without either it reads as its folder, not as "GrantTap".
      title: text(presentableTitle(item.taskId ? undefined : latestRequest(item.sessionId)), 128)
        || text(presentableTitle(item.title), 128) || text(folderName(item.cwd), 128) || 'GrantTap',
      preview: text(item.summary, 256),
      state: item.state, lastActivityAt: item.lastActivityAt,
    })) : []};
}
