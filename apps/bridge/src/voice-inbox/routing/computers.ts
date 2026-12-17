import type { CodingAgent } from '../../../../../packages/protocol/schema';
import type { Effort } from './agents';
import { findName, sameWord, words } from './names';

/** A model a computer advertises for one agent, with the efforts it offers when the computer said so. */
export type ModelEntry = { provider: CodingAgent; id: string; label?: string; efforts?: readonly Effort[] };
/** One of the person's computers: its name, the names they say it by, its agents and their models. */
export type ComputerEntry = { id: string; name: string; aliases?: readonly string[]; providers: readonly CodingAgent[];
  models?: readonly ModelEntry[] };
export type ComputerCatalog = { computers?: readonly ComputerEntry[]; defaultComputer?: string };
export type ComputerResolution =
  | { status: 'resolved'; computerId: string; via: 'explicit' | 'spoken' | 'project' | 'default' }
  | { status: 'unresolved'; reason: 'computer_unresolved' | 'computer_ambiguous' | 'computer_unbound'; candidates: string[] };

const TARGET = new Set(['на', 'on']);
/** Words that may stand between "на" and the computer: "на моём домашнем Маке". */
const DESCRIBING = /^(мо[её]м|сво[её]м|этом|том|my|the|this|home|work|\p{L}+(ом|ем|ём|ой|ей|ым|им))$/u;

/** Kinds of computer a person names without its name, and the words of a computer name that make it one. */
const KINDS: Array<{ spoken: readonly string[]; named: RegExp }> = [
  { spoken: ['мак', 'мака', 'маке', 'маку', 'маком', 'макбук', 'макбука', 'макбуке', 'макбуку', 'аймак', 'аймаке', 'mac',
    'macbook', 'imac'], named: /^(mac|macbook|imac|macmini)$/u },
  { spoken: ['ноут', 'ноута', 'ноуте', 'ноуту', 'ноутбук', 'ноутбука', 'ноутбуке', 'ноутбуку', 'лэптоп', 'лэптопе', 'laptop',
    'notebook'], named: /^(macbook|laptop|notebook|book)$/u },
  { spoken: ['студия', 'студии', 'студию', 'студио', 'studio'], named: /^studio$/u },
  { spoken: ['пк', 'писи', 'винда', 'винде', 'винду', 'виндоус', 'виндовс', 'windows', 'pc', 'десктоп', 'десктопе', 'desktop'],
    named: /^(pc|windows|desktop)$/u },
];

function sayable(computer: ComputerEntry): string[][] {
  return [computer.name, ...(computer.aliases ?? [])].map(words).filter(name => name.length > 0);
}

/** Positions in `list` that a computer name may start at: right after "на", or after "на" and describing words. */
function afterTarget(list: readonly string[], at: number): boolean {
  for (let back = at - 1; back >= Math.max(0, at - 3); back -= 1) {
    if (TARGET.has(list[back]!)) return true;
    if (!DESCRIBING.test(list[back]!)) return false;
  }
  return false;
}

/** Computers the request sends the work to. A kind ("на маке") counts only for computers whose name is of that kind. */
function spoken(request: string, computers: readonly ComputerEntry[]): Set<string> {
  const list = words(request), found = new Set<string>();
  for (const computer of computers) {
    if (sayable(computer).some(name => findName(list, name).some(at => afterTarget(list, at)))) found.add(computer.id);
  }
  if (found.size > 0) return found;
  list.forEach((word, at) => {
    const kind = KINDS.find(item => item.spoken.some(form => sameWord(word, form) || word === form));
    if (!kind || !afterTarget(list, at)) return;
    for (const computer of computers) if (words(computer.name).some(part => kind.named.test(part))) found.add(computer.id);
  });
  return found;
}

/**
 * The computer a request runs on, among the person's computers only: the one they chose on the card, the
 * one said after "на", the only one the Project has a folder on, or the default. `projectComputers`
 * lists where the Project can run; a computer without its folder is never chosen. `null`: no computers
 * are known, so nothing is routed by computer.
 */
export function resolveComputer(input: { request: string; explicit?: string; projectComputers?: readonly string[] },
  catalog: ComputerCatalog): ComputerResolution | null {
  const computers = catalog.computers ?? [];
  if (computers.length === 0) return null;
  const known = new Set(computers.map(computer => computer.id));
  const allowed = (input.projectComputers ?? [...known]).filter(id => known.has(id));
  if (input.explicit !== undefined) {
    return known.has(input.explicit) ? { status: 'resolved', computerId: input.explicit, via: 'explicit' }
      : { status: 'unresolved', reason: 'computer_unresolved', candidates: allowed };
  }
  const said = [...spoken(input.request, computers)];
  if (said.length > 1) return { status: 'unresolved', reason: 'computer_ambiguous', candidates: said };
  if (said.length === 1) {
    return allowed.includes(said[0]!) ? { status: 'resolved', computerId: said[0]!, via: 'spoken' }
      : { status: 'unresolved', reason: 'computer_unbound', candidates: allowed };
  }
  if (input.projectComputers && allowed.length === 1) return { status: 'resolved', computerId: allowed[0]!, via: 'project' };
  if (catalog.defaultComputer && allowed.includes(catalog.defaultComputer)) {
    return { status: 'resolved', computerId: catalog.defaultComputer, via: 'default' };
  }
  if (allowed.length === 1) return { status: 'resolved', computerId: allowed[0]!, via: 'default' };
  return { status: 'unresolved', reason: 'computer_unresolved', candidates: allowed };
}
