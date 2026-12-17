import { isImperative, isReportVerb } from './lexicon';
import type { Token } from './text';

/**
 * Commands said freely, read only in a recording that opened with the start phrase: the person said
 * these are tasks, so "давай ты перепроверишь", "обнови README" or "сгенерировать картинку" count
 * without the "Agent, do this" form. Such a request is always marked for the person to look at.
 */
const PURPOSE = new Set(['чтобы', 'чтоб', 'щоб', 'щоби']);
const LETS = new Set(['давай', 'давайте']);
const YOU = new Set(['ты', 'вы', 'ти']);
/** Words that look like an infinitive but are not one. */
const NOT_VERBS = new Set(['опять', 'память', 'печать', 'кровать', 'благодать']);

function infinitive(word: string): boolean {
  if (word.length < 5 || /сть$/u.test(word) || NOT_VERBS.has(word)) return false;
  return /(ать|ять|еть|ить|ыть|нуть|ться|тись)$/u.test(word) || (word.length >= 6 && /(ити|ати|яти|іти)$/u.test(word));
}

/** `skip` leaves out words inside quotation marks. */
export function looseCommand(list: readonly Token[], skip: (token: Token) => boolean): boolean {
  let clause = 0;
  for (let index = 0; index < list.length; index += 1) {
    if (index > 0 && list[index - 1]!.pause) clause = index;
    const token = list[index]!, word = token.word;
    if (skip(token)) continue;
    const before = list.slice(clause, index).map(item => item.word).filter(item => item !== 'бы');
    if (before.at(-1) === 'не') continue;
    if (isImperative(word)) return true;
    if (LETS.has(word) && YOU.has(list[index + 1]?.word ?? '') && /(ешь|ишь|ете|ите)$/u.test(list[index + 2]?.word ?? '')) return true;
    if (infinitive(word) && !before.some(item => PURPOSE.has(item)) && !isReportVerb(before.at(-1))) return true;
  }
  return false;
}

/** A line that stops mid-sentence ("например,") goes on in the next line of the same voice. */
export const unterminated = (text: string) => !/[.!?…;]\s*$/u.test(text);
