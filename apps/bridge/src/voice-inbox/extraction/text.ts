/**
 * Text as Voice Inbox compares it: NFKC, lower case, ё as е, apostrophes inside a word dropped, every
 * other punctuation mark and run of spaces one space. Each folded character keeps the index of the
 * source character it came from, so a match is always shown and quoted from the original words.
 */
export type Folded = { text: string; origin: number[] };

/** One word of a sentence: folded form, original spelling, its source span, and a pause (`,` `:` `—`) after it. */
export type Token = { word: string; raw: string; start: number; end: number; pause: boolean };

/** A sentence of a segment with its offsets in that segment. */
export type Sentence = { text: string; start: number; end: number };

const letter = /[\p{L}\p{N}]/u;
const apostrophe = /['’ʼ`]/u;
const mark = /\p{M}/u;

function foldChar(char: string): string {
  return char.normalize('NFKC').toLowerCase().replaceAll('ё', 'е');
}

export function fold(source: string): Folded {
  let text = '';
  const origin: number[] = [];
  let index = 0;
  for (const char of source) {
    const at = index;
    index += char.length;
    if (mark.test(char)) continue;
    if (apostrophe.test(char) && letter.test(text.at(-1) ?? '') && letter.test(source[index] ?? '')) continue;
    for (const out of foldChar(char)) {
      if (letter.test(out)) { text += out; origin.push(at); }
      else if (text.length > 0 && !text.endsWith(' ')) { text += ' '; origin.push(at); }
    }
  }
  if (text.endsWith(' ')) { text = text.slice(0, -1); origin.pop(); }
  origin.push(source.length);
  return { text, origin };
}

export function foldWord(word: string): string {
  return fold(word).text;
}

/** The words of `source`, with the punctuation that follows each kept as `pause`. */
export function tokens(source: string): Token[] {
  const list: Token[] = [];
  const pattern = /[\p{L}\p{N}\p{M}]+(?:['’ʼ`][\p{L}\p{N}\p{M}]+)*/gu;
  for (const match of source.matchAll(pattern)) {
    const start = match.index, end = start + match[0].length;
    const after = /^\s*([,:;—–-])/u.exec(source.slice(end));
    const hyphenated = after?.[1] === '-' && /^-[\p{L}]/u.test(source.slice(end));
    list.push({ word: foldWord(match[0]), raw: match[0], start, end, pause: Boolean(after) && !hyphenated });
  }
  return list;
}

/** Start offsets in `folded.text` where `phrase` (already folded) stands as whole words. */
export function wholeWordMatches(folded: Folded, phrase: string): number[] {
  const padded = ` ${folded.text} `, needle = ` ${phrase} `;
  const found: number[] = [];
  for (let at = padded.indexOf(needle); at !== -1; at = padded.indexOf(needle, at + 1)) found.push(at);
  return found;
}

/** Source span of folded characters `[from, to)`. */
export function sourceSpan(folded: Folded, from: number, to: number): { start: number; end: number } {
  return { start: folded.origin[from]!, end: (folded.origin[to - 1] ?? folded.origin[from]!) + 1 };
}

export function sentences(source: string): Sentence[] {
  const parts: Sentence[] = [];
  let start = 0;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (!'.!?…;\n'.includes(char)) continue;
    if (char === '.' && /\d/.test(source[index - 1] ?? '') && /\d/.test(source[index + 1] ?? '')) continue;
    let end = index + 1;
    while (end < source.length && '.!?…'.includes(source[end]!)) end += 1;
    push(parts, source, start, end);
    start = end;
    index = end - 1;
  }
  push(parts, source, start, source.length);
  return parts;
}

function push(parts: Sentence[], source: string, from: number, to: number): void {
  let start = from, end = to;
  while (start < end && /\s/.test(source[start]!)) start += 1;
  while (end > start && /\s/.test(source[end - 1]!)) end -= 1;
  if (end > start && letter.test(source.slice(start, end))) parts.push({ text: source.slice(start, end), start, end });
}
