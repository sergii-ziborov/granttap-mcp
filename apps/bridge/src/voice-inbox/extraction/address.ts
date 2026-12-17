import { agentAt, type AgentKey, DATIVE, DELEGATE, isImperative, LEAD_INS, REASSIGN, REPORTED } from './lexicon';
import type { Token } from './text';

/** Where a sentence speaks to an assistant: the name's tokens and where the request after it begins. */
export type Address = { key: AgentKey; spoken: string; first: number; next: number };

/** Character ranges inside quotation marks, where nothing is ever the person's own request. */
export function quotedRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const pairs: Record<string, string> = { '«': '»', '“': '”', '„': '“', '"': '"', '‘': '’' };
  for (let index = 0; index < text.length; index += 1) {
    const close = pairs[text[index]!];
    if (!close) continue;
    const end = text.indexOf(close, index + 1);
    if (end === -1) { ranges.push([index, text.length]); break; }
    ranges.push([index, end]);
    index = end;
  }
  return ranges;
}

const inside = (ranges: Array<[number, number]>, at: number) => ranges.some(([from, to]) => at > from && at < to);

function opensClause(list: readonly Token[], index: number): boolean {
  let start = index;
  while (start > 0 && !list[start - 1]!.pause) start -= 1;
  return list.slice(start, index).every(token => LEAD_INS.has(token.word));
}

function reported(list: readonly Token[], index: number): boolean {
  return REPORTED.test(list.slice(0, index).map(token => token.word).join(' '));
}

/** `offset` places the sentence's tokens in the segment, whose quoted ranges are `quotes`. */
export function findAddress(list: readonly Token[], quotes: Array<[number, number]>, offset: number): Address | null {
  for (let index = 0; index < list.length; index += 1) {
    const agent = agentAt(list, index);
    if (!agent) continue;
    if (inside(quotes, offset + list[index]!.start) || reported(list, index) || !opensClause(list, index)) continue;
    const last = list[index + agent.length - 1]!, after = list[index + agent.length];
    const delegated = index > 0 && DELEGATE.has(list[index - 1]!.word);
    const spoken = last.pause || delegated || DELEGATE.has(after?.word ?? '') || isImperative(after?.word);
    if (!spoken || (agent.length === 1 && DATIVE.has(last.word) && !last.pause)) continue;
    let next = index + agent.length;
    while (next < list.length && DELEGATE.has(list[next]!.word)) next += 1;
    return { key: agent.key, spoken: list.slice(index, index + agent.length).map(token => token.raw).join(' '),
      first: index, next };
  }
  return null;
}

/** The assistant a sentence names anywhere outside quotes and reported speech; the last one when several. */
export function namedAgent(list: readonly Token[], quotes: Array<[number, number]>, offset: number)
  : { key: AgentKey; spoken: string; dative: boolean } | null {
  let found: { key: AgentKey; spoken: string; dative: boolean } | null = null;
  for (let index = 0; index < list.length; index += 1) {
    const agent = agentAt(list, index);
    if (!agent || inside(quotes, offset + list[index]!.start) || reported(list, index)) continue;
    const parts = list.slice(index, index + agent.length);
    found = { key: agent.key, spoken: parts.map(token => token.raw).join(' '),
      dative: agent.length === 1 && DATIVE.has(parts[0]!.word) };
    index += agent.length - 1;
  }
  return found;
}

/** "Нет, план всё-таки Кодексу" / "not Claude but Codex": the earlier request goes to the agent named last. */
export function handover(list: readonly Token[], folded: string, quotes: Array<[number, number]>, offset: number)
  : { key: AgentKey; spoken: string } | null {
  const named = namedAgent(list, quotes, offset);
  if (!named || named.key === 'granttap') return null;
  return REASSIGN.test(folded) || named.dative ? named : null;
}
