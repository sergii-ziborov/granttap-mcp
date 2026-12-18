import { cyrillicReadings, findName, isName, nearWord, words } from './names';

/** A Project the person allowed Voice Inbox to route to, with the names they say it by. */
export type ProjectEntry = { id: string; name: string; aliases?: readonly string[];
  /** Computers that have a folder for this Project; absent: any. */
  computers?: readonly string[] };
export type ProjectResolution =
  /** `near`: a name misheard by one letter; the person checks the guess. */
  | { status: 'resolved'; projectId: string; via: 'explicit' | 'spoken' | 'request' | 'near' }
  | { status: 'unresolved'; reason: 'project_unresolved' | 'project_ambiguous'; candidates: string[] };

const TARGET = new Set(['для', 'for', 'в', 'во', 'in', 'по', 'проект', 'проекта', 'проекте', 'проекту', 'project', 'у']);
const COMPARISON = new Set(['как', 'like', 'як', 'типа', 'аналогично', 'similar']);

/** A Project's name, its aliases and, for a Latin name, how it sounds in Russian ("crabrix" → "крабрикс"). */
const names = (project: ProjectEntry) => [project.name, ...(project.aliases ?? []), ...cyrillicReadings(project.name)]
  .map(words);

function unresolved(candidates: Set<string>, projects: readonly ProjectEntry[]): ProjectResolution {
  const ordered = projects.map(project => project.id).filter(id => candidates.has(id));
  return { status: 'unresolved', reason: ordered.length > 1 ? 'project_ambiguous' : 'project_unresolved', candidates: ordered };
}

/** Where `name` stands in `list`: exactly, or with one letter misheard when it is a single word. */
function places(list: readonly string[], name: readonly string[], near: boolean): number[] {
  if (!near) return findName(list, name);
  return name.length === 1 ? list.flatMap((word, at) => (nearWord(word, name[0]!) ? [at] : [])) : [];
}

/** Projects the request names, as targets ("для Крабрикса") or plain mentions; comparisons ("как в X") are left out. */
function mentioned(request: string, projects: readonly ProjectEntry[], near = false) {
  const list = words(request), targets = new Set<string>(), plain = new Set<string>();
  for (const project of projects) {
    for (const name of names(project)) {
      for (const at of places(list, name, near)) {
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
  const spoken = input.spokenProject ? words(input.spokenProject) : [];
  const said = (near: boolean) => new Set(spoken.length === 0 ? [] : projects.filter(project => names(project).some(name => near
    ? spoken.length === 1 && name.length === 1 && nearWord(spoken[0]!, name[0]!)
    : isName(input.spokenProject!, name.join(' ')))).map(project => project.id));
  const heard = (near: boolean) => {
    const { targets, plain } = mentioned(input.request, projects, near);
    return targets.size > 0 ? targets : plain;
  };
  // Exact names first, the spoken Project before the request's words; a one-letter guess only when nothing is exact.
  const tries = [[() => said(false), 'spoken'], [() => heard(false), 'request'], [() => said(true), 'near'],
    [() => heard(true), 'near']] as const;
  for (const [pool, via] of tries) {
    const found = pool();
    if (found.size === 1) return { status: 'resolved', projectId: [...found][0]!, via };
    if (found.size > 1) return unresolved(found, projects);
  }
  return unresolved(new Set(), projects);
}
