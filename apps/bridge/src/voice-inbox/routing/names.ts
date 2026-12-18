import { fold } from '../extraction/text';

/** Russian and Ukrainian case endings a spoken name may carry: "Крабрикса", "Свиплуме", "Архитектору". */
const ENDINGS = new Set(['а', 'у', 'е', 'ом', 'ой', 'ы', 'и', 'ов', 'ам', 'ах', 'ами', 'ою', 'ю', 'я', 'ем', 'ові', 'і']);

export function words(text: string): string[] {
  const folded = fold(text).text;
  return folded.length === 0 ? [] : folded.split(' ');
}

/** Endings that replace the last vowel of a name: "Студия" → "Студии", "Винда" → "Винде". */
const VOWEL_SWAPS = new Set(['а', 'я', 'ы', 'и', 'е', 'у', 'ю', 'ой', 'ей', 'ою', 'ею', 'ам', 'ям', 'ах', 'ях']);

/** `spoken` is `name` or `name` with one case ending; short or Latin-only names must match exactly. */
export function sameWord(spoken: string, name: string): boolean {
  if (spoken === name) return true;
  if (name.length >= 5 && /[ая]$/u.test(name) && spoken.startsWith(name.slice(0, -1))
    && VOWEL_SWAPS.has(spoken.slice(name.length - 1))) return true;
  if (name.length < 4 || !spoken.startsWith(name)) return false;
  return ENDINGS.has(spoken.slice(name.length));
}

/** Start indexes in `list` where every word of `name` follows, the last one possibly inflected. */
export function findName(list: readonly string[], name: readonly string[]): number[] {
  if (name.length === 0) return [];
  const found: number[] = [];
  for (let start = 0; start + name.length <= list.length; start += 1) {
    const fits = name.every((word, offset) => offset === name.length - 1
      ? sameWord(list[start + offset]!, word) : list[start + offset] === word);
    if (fits) found.push(start);
  }
  return found;
}

/** The whole of `spoken` is the name, in any case form. */
export function isName(spoken: string, name: string): boolean {
  const said = words(spoken), wanted = words(name);
  return said.length === wanted.length && findName(said, wanted).length === 1;
}

/** At most one letter wrong, missing or extra. */
function oneEditApart(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;
  let at = 0, other = 0, edits = 0;
  while (at < left.length && other < right.length) {
    if (left[at] === right[other]) { at += 1; other += 1; continue; }
    edits += 1;
    if (edits > 1) return false;
    if (left.length >= right.length) at += 1;
    if (left.length <= right.length) other += 1;
  }
  return edits + (left.length - at) + (right.length - other) <= 1;
}

/**
 * `spoken`, or it without one case ending, is the one-word `name` with one letter misheard ("Кабрикса" for
 * "Крабрикс"). Names under six letters are too short to guess.
 */
export function nearWord(spoken: string, name: string): boolean {
  if (name.length < 6) return false;
  const stems = [spoken, ...[...ENDINGS].filter(ending => spoken.endsWith(ending)).map(ending => spoken.slice(0, -ending.length))];
  return stems.some(stem => oneEditApart(stem, name));
}

/**
 * How a Latin Project name sounds in Russian letters, so "в Крабриксе" finds the folder `crabrix`. It is a
 * reading by ear, not a spelling rule: the matcher already forgives case endings and one misheard letter.
 */

/** Letter groups read as one sound, longest first. */
const GROUPS: ReadonlyArray<readonly [string, string]> = [
  ['tion', 'шн'], ['sch', 'ш'], ['tch', 'ч'], ['sh', 'ш'], ['ch', 'ч'], ['zh', 'ж'], ['kh', 'х'], ['ph', 'ф'],
  ['th', 'т'], ['ck', 'к'], ['qu', 'кв'], ['ee', 'и'], ['ea', 'и'], ['oo', 'у'], ['ou', 'ау'], ['ai', 'ей'],
  ['ay', 'ей'], ['ey', 'ей'], ['oa', 'о'],
];
const LETTERS: Readonly<Record<string, string>> = {
  a: 'а', b: 'б', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'и', j: 'дж', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о',
  p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'кс', z: 'з',
};
const VOWELS = new Set(['a', 'e', 'i', 'o', 'u', 'y']);
/** Readings shorter than this would match ordinary words ("Do" → "до"). */
const MIN_LETTERS = 5;

function readWord(word: string): string {
  let out = '';
  for (let at = 0; at < word.length;) {
    const rest = word.slice(at), char = word[at]!, next = word[at + 1];
    const group = GROUPS.find(([latin]) => rest.startsWith(latin));
    if (group) { out += group[1]; at += group[0].length; continue; }
    if (rest === 'ge') { out += 'дж'; break; }
    if (rest === 'e' && at > 1 && !VOWELS.has(word[at - 1]!)) break;
    if (char === 'c') out += next !== undefined && 'eiy'.includes(next) ? 'с' : 'к';
    else if (char === 'y') out += at === 0 ? 'й' : 'и';
    else out += LETTERS[char] ?? char;
    at += 1;
  }
  return out.replace(/([а-я])\1+/gu, '$1');
}

/** Words of a name: split at anything but letters and digits, and also at camel-case humps when `humps`. */
function nameWords(name: string, humps: boolean): string[] {
  const spaced = humps ? name.replace(/([a-z0-9])([A-Z])/gu, '$1 $2') : name;
  return spaced.toLowerCase().split(/[^a-z0-9]+/u).filter(word => word.length > 0);
}

/** The Russian readings of a Latin name, joined and split at its camel-case humps; none for other names. */
export function cyrillicReadings(name: string): string[] {
  if (!/[A-Za-z]/u.test(name)) return [];
  const readings = [false, true].map(humps => nameWords(name, humps).map(readWord).join(' '))
    .filter(reading => reading.replace(/[^а-я]/gu, '').length >= MIN_LETTERS);
  return [...new Set(readings)];
}
