import { findName, isName, words } from './names';

/** A Project the person allowed Voice Inbox to route to, with the names they say it by. */
export type ProjectEntry = { id: string; name: string; aliases?: readonly string[] };
export type ProjectResolution =
  | { status: 'resolved'; projectId: string; via: 'explicit' | 'spoken' | 'request' }
  | { status: 'unresolved'; reason: 'project_unresolved' | 'project_ambiguous'; candidates: string[] };

const TARGET = new Set(['для', 'for', 'в', 'во', 'in', 'по', 'проект', 'проекта', 'проекте', 'проекту', 'project', 'у']);
const COMPARISON = new Set(['как', 'like', 'як', 'типа', 'аналогично', 'similar']);

const names = (project: ProjectEntry) => [project.name, ...(project.aliases ?? [])].map(words);

function unresolved(candidates: Set<string>, projects: readonly ProjectEntry[]): ProjectResolution {
  const ordered = projects.map(project => project.id).filter(id => candidates.has(id));
  return { status: 'unresolved', reason: ordered.length > 1 ? 'project_ambiguous' : 'project_unresolved', candidates: ordered };
}

/** Projects the request names, as targets ("для Крабрикса") or plain mentions; comparisons ("как в X") are left out. */
function mentioned(request: string, projects: readonly ProjectEntry[]) {
  const list = words(request), targets = new Set<string>(), plain = new Set<string>();
  for (const project of projects) {
    for (const name of names(project)) {
      for (const at of findName(list, name)) {
        const before = list.slice(Math.max(0, at - 2), at);
        if (before.some(word => COMPARISON.has(word))) continue;
        (TARGET.has(list[at - 1] ?? '') ? targets : plain).add(project.id);
      }
    }
  }
  return { targets, plain };
}

/**
 * The Project a request is for, among the allowed ones only. In this first version it is chosen without
 * asking only when exactly one Project fits; no folder or binding is ever taken from the words.
 */
export function resolveProject(input: { spokenProject: string | null; request: string; explicit?: string },
  projects: readonly ProjectEntry[]): ProjectResolution {
  if (input.explicit !== undefined) {
    return projects.some(project => project.id === input.explicit)
      ? { status: 'resolved', projectId: input.explicit, via: 'explicit' }
      : { status: 'unresolved', reason: 'project_unresolved', candidates: [] };
  }
  if (input.spokenProject) {
    const spoken = input.spokenProject;
    const fits = new Set(projects.filter(project => [project.name, ...(project.aliases ?? [])]
      .some(name => isName(spoken, name))).map(project => project.id));
    if (fits.size === 1) return { status: 'resolved', projectId: [...fits][0]!, via: 'spoken' };
    if (fits.size > 1) return unresolved(fits, projects);
  }
  const { targets, plain } = mentioned(input.request, projects);
  const pool = targets.size > 0 ? targets : plain;
  return pool.size === 1 ? { status: 'resolved', projectId: [...pool][0]!, via: 'request' } : unresolved(pool, projects);
}
