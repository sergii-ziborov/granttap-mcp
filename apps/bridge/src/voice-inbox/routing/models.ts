import type { CodingAgent } from '../../../../../packages/protocol/schema';
import type { Effort } from './agents';
import type { ComputerEntry, ModelEntry } from './computers';
import { sameWord, words } from './names';

export type ModelResolution = { status: 'resolved'; model: string; provider: CodingAgent }
  | { status: 'unresolved'; reason: 'model_unavailable' };
export type EffortResolution = { status: 'resolved'; effort: Effort } | { status: 'unresolved'; reason: 'effort_unavailable' };

/** Spoken forms of model words: "в Опусе" is Opus, "на Соле" is Sol. */
const SPOKEN: Record<string, string> = { опус: 'opus', соннет: 'sonnet', сонет: 'sonnet', хайку: 'haiku', фейбл: 'fable',
  фэйбл: 'fable', сол: 'sol', терра: 'terra', луна: 'luna', джипити: 'gpt', гпт: 'gpt', флэш: 'flash', флеш: 'flash',
  нано: 'nano', мини: 'mini', про: 'pro', композер: 'composer' };
/** Model words that are ordinary words too: they count only after a cue ("в Луне", "GPT Sol"). */
const COMMON = new Set(['sol', 'terra', 'luna', 'flash', 'nano', 'mini', 'pro', 'composer']);
const CUE = new Set(['в', 'во', 'на', 'через', 'с', 'со', 'модель', 'модели', 'моделью', 'model', 'using', 'with', 'in', 'on',
  'gpt', 'opus', 'sonnet', 'haiku', 'fable']);
/** Words every model of an agent shares, so they tell no model apart. */
const SHARED = new Set(['claude', 'gpt', 'codex', 'cursor', 'grok', 'gemini', 'model', 'latest', 'preview']);

const SHORT = new Set(['а', 'у', 'е', 'ом', 'ой', 'ы', 'и']);

/** `word` is `form` in some case: "Опусе", "Соле", "Луне". */
function inflected(word: string, form: string): boolean {
  if (sameWord(word, form)) return true;
  if (/[ая]$/u.test(form)) return form.length >= 4 && word.startsWith(form.slice(0, -1)) && SHORT.has(word.slice(form.length - 1));
  return form.length >= 3 && word.startsWith(form) && SHORT.has(word.slice(form.length));
}

function latin(word: string): string {
  const form = SPOKEN[word] ? word : Object.keys(SPOKEN).find(candidate => inflected(word, candidate));
  return form ? SPOKEN[form]! : word;
}

const nameOf = (model: ModelEntry) => [model.label ?? '', model.id].map(words).filter(name => name.length > 0);

/** How strongly `list` names `model`: the words of a whole name, or one telling word of it. */
function score(list: readonly string[], model: ModelEntry): number {
  let best = 0;
  for (const name of nameOf(model)) {
    for (let at = 0; at + name.length <= list.length; at += 1) {
      if (name.length > 1 && name.every((word, offset) => list[at + offset] === word)) best = Math.max(best, name.length + 1);
    }
    for (const word of name) {
      if (SHARED.has(word) || /^\d+$/u.test(word)) continue;
      const at = list.indexOf(word);
      if (at !== -1 && (!COMMON.has(word) || CUE.has(list[at - 1] ?? ''))) best = Math.max(best, 1);
    }
  }
  return best;
}

/** Whether the request names a model at all, known here or not. */
function namesModel(list: readonly string[]): boolean {
  return list.some((word, at) => Object.values(SPOKEN).includes(word) && (!COMMON.has(word) || CUE.has(list[at - 1] ?? '')))
    || list.some((word, at) => word === 'gpt' && /^\d+$/u.test(list[at + 1] ?? ''));
}

/**
 * The model a request asks for, among the models the computer advertises for the agent; with no agent
 * named, any agent's. A family name ("Опус") takes its plain alias when the computer offers one, else
 * its first model. `null`: no model was said.
 */
export function resolveModel(input: { request: string; provider: CodingAgent | null }, computer: ComputerEntry)
  : ModelResolution | null {
  const list = words(input.request).map(latin);
  const offered = (computer.models ?? []).filter(model => input.provider === null || model.provider === input.provider);
  const scored = offered.map(model => ({ model, score: score(list, model) })).filter(item => item.score > 0);
  if (scored.length === 0) return namesModel(list) ? { status: 'unresolved', reason: 'model_unavailable' } : null;
  const top = Math.max(...scored.map(item => item.score));
  const best = scored.filter(item => item.score === top).map(item => item.model);
  if (new Set(best.map(model => model.provider)).size > 1) return { status: 'unresolved', reason: 'model_unavailable' };
  const plain = best.find(model => list.includes(model.id));
  const chosen = plain ?? best[0]!;
  return { status: 'resolved', model: chosen.id, provider: chosen.provider };
}

const LEVELS: Array<[Effort, RegExp]> = [
  ['ultra', /^(ультра|ultra)$/u],
  ['max', /^(максимальн\p{L}*|максимум\p{L}*|max|maximum)$/u],
  ['xhigh', /^(xhigh|экстра)$/u],
  ['high', /^(высок\p{L}*|high)$/u],
  ['medium', /^(средн\p{L}*|medium)$/u],
  ['low', /^(низк\p{L}*|low)$/u],
];
const EFFORT_CUE = /^(effort|эффорт\p{L}*|эфорт\p{L}*|усили\p{L}*|reasoning|ризонинг\p{L}*|думай|думать|подумай|режим\p{L}*|уровн\p{L}*|уровень|thinking)$/u;

/**
 * The effort a request asks for: a level next to its cue ("с высоким effort", "в режиме ультра", "думай на
 * максималках"). It must be one the model offers when the computer listed them. `null`: none was said.
 */
export function resolveEffort(request: string, offered?: readonly Effort[]): EffortResolution | null {
  const list = words(request);
  let found: Effort | null = null;
  list.forEach((word, at) => {
    if (found) return;
    if (word === 'максималках') { found = 'max'; return; }
    const level = LEVELS.find(([, pattern]) => pattern.test(word))?.[0];
    const near = [list[at - 2], list[at - 1], list[at + 1], list[at + 2]];
    if (level && near.some(item => item !== undefined && EFFORT_CUE.test(item))) found = level;
  });
  if (found === null) return null;
  return offered && !offered.includes(found) ? { status: 'unresolved', reason: 'effort_unavailable' }
    : { status: 'resolved', effort: found };
}
