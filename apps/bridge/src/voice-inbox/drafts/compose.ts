import type { Constraint } from '../extraction/scan';

/**
 * The exact text an agent receives: the request, the expected result and every restriction, nothing
 * else from the meeting. Labels follow the request's language so the agent reads one language.
 */
export type Composable = { request: string; result: string | null; constraints: readonly Constraint[] };

const labels = {
  ru: { result: 'Ожидаемый результат', constraints: 'Ограничения', hidden: '[скрыто]' },
  uk: { result: 'Очікуваний результат', constraints: 'Обмеження', hidden: '[приховано]' },
  en: { result: 'Expected result', constraints: 'Constraints', hidden: '[redacted]' },
} as const;

export function languageOf(text: string): keyof typeof labels {
  if (/[іїєґ]/iu.test(text)) return 'uk';
  return /\p{Script=Cyrillic}/u.test(text) ? 'ru' : 'en';
}

export function composeText(draft: Composable): string {
  const words = labels[languageOf(draft.request)];
  const lines = [draft.request.trim()];
  if (draft.result) lines.push(`${words.result}: ${draft.result.trim()}`);
  if (draft.constraints.length > 0) lines.push(`${words.constraints}: ${draft.constraints.map(item => item.text).join('; ')}`);
  return lines.join('\n');
}

const SECRETS: RegExp[] = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b[0-9a-f]{32,}\b/gi,
  /(?<![\w.])[A-Za-z0-9+/_-]{40,}={0,2}/g,
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
];
const LABELLED = /((?:пароль|password|passwd|пин|pin|токен|token|ключ|секрет|secret)\s*(?::|—|-|это|is)?\s+)(\S+?)(?=[\s,.;!?]|$)/giu;
const PHONE = /\+?\d[\d\s().-]{8,}\d/g;

/** Removes secrets, addresses and phone numbers; `redacted` says whether anything was removed. */
export function redact(text: string): { text: string; redacted: boolean } {
  const hidden = labels[languageOf(text)].hidden;
  let out = text;
  for (const pattern of SECRETS) out = out.replace(pattern, hidden);
  out = out.replace(LABELLED, (_all, label: string, value: string) => value === hidden ? `${label}${value}` : `${label}${hidden}`);
  out = out.replace(PHONE, match => (match.match(/\d/g) ?? []).length >= 10 ? hidden : match);
  return { text: out, redacted: out !== text };
}
