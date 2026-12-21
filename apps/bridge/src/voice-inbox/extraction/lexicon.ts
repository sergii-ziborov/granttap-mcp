import type { Token } from './text';

/**
 * Spoken Russian, Ukrainian and English forms Voice Inbox recognises without any language model. All
 * entries are folded (see `text.ts`). A key names what was said, not a provider: `gpt`, `gemini` and
 * `qwen` stay unresolved until the person maps them, and `granttap` addresses GrantTap itself.
 */
export type AgentKey = 'claude' | 'codex' | 'cursor' | 'grok' | 'antigravity' | 'kimi' | 'gpt' | 'gemini' | 'qwen'
  | 'granttap' | 'both';

const words: Record<AgentKey, string[]> = {
  claude: ['claude', 'клод', 'клода', 'клоду', 'клодом', 'клоде', 'клауд', 'клауде', 'клоуд'],
  codex: ['codex', 'кодекс', 'кодекса', 'кодексу', 'кодексом', 'кодексе', 'кодэкс'],
  cursor: ['cursor', 'курсор', 'курсора', 'курсору', 'курсором'],
  grok: ['grok', 'грок', 'грока', 'гроку', 'гроком'],
  antigravity: ['antigravity', 'антигравити', 'антигравіті', 'антигравитация'],
  kimi: ['kimi', 'кими', 'киме', 'кіми', 'кімі'],
  gpt: ['gpt', 'гпт', 'джипити', 'джипиті', 'chatgpt', 'чатгпт', 'сол', 'солу'],
  gemini: ['gemini', 'джемини', 'джеміні', 'гемини'],
  qwen: ['qwen', 'квен', 'квену'],
  granttap: ['granttap', 'грантап', 'грантапу', 'грантапе', 'грантэп', 'гранттап', 'гранттапу', 'гранттапе'],
  both: ['оба', 'обе', 'обоим', 'обидва', 'обидві', 'both'],
};
const phrases: Array<[string[], AgentKey]> = [
  [['claude', 'code'], 'claude'], [['клод', 'код'], 'claude'], [['chat', 'gpt'], 'gpt'], [['чат', 'гпт'], 'gpt'],
  [['джи', 'пи', 'ти'], 'gpt'], [['грант', 'тап'], 'granttap'], [['grant', 'tap'], 'granttap'],
];
const byWord = new Map(Object.entries(words).flatMap(([key, list]) => list.map(word => [word, key as AgentKey])));

/** Dative forms: "to Codex", the recipient of a handed-over task rather than the one spoken to. */
export const DATIVE = new Set(['клоду', 'кодексу', 'курсору', 'гроку', 'солу', 'квену', 'грантапу', 'гранттапу', 'обоим']);

export function agentAt(list: readonly Token[], index: number): { key: AgentKey; length: number } | null {
  for (const [parts, key] of phrases) {
    if (parts.every((part, offset) => list[index + offset]?.word === part)) return { key, length: parts.length };
  }
  const key = byWord.get(list[index]?.word ?? '');
  return key ? { key, length: 1 } : null;
}

/** Words that may stand before a name and still leave it the first word of a request. */
export const LEAD_INS = new Set(['а', 'и', 'но', 'так', 'ну', 'ок', 'окей', 'ладно', 'слушай', 'слушайте', 'эй',
  'теперь', 'сейчас', 'тогда', 'еще', 'пожалуйста', 'пусть', 'давай', 'і', 'та', 'слухай', 'тепер', 'нехай',
  'будь', 'ласка', 'hey', 'ok', 'okay', 'so', 'and', 'now', 'then', 'please', 'also', 'let', 'lets', 'alright']);
export const DELEGATE = new Set(['пусть', 'нехай', 'let']);

/** Words said around a task that carry none of it: "Что нужно сделать?", "Ну что, давай.", "Спасибо!". */
const ASIDE = new Set(['а', 'и', 'ну', 'так', 'вот', 'итак', 'короче', 'значит', 'ладно', 'ок', 'окей', 'ага', 'угу', 'да',
  'хорошо', 'отлично', 'понял', 'поняла', 'понятно', 'давай', 'давайте', 'поехали', 'вперед', 'все', 'спасибо', 'что',
  'как', 'нужно', 'надо', 'нам', 'мне', 'тебе', 'вам', 'мы', 'ты', 'вы', 'сделать', 'делать', 'делаем', 'сделаем', 'будем',
  'еще', 'дальше', 'теперь', 'сейчас', 'що', 'як', 'треба', 'зробити', 'робити', 'робимо', 'будемо', 'далі', 'дякую',
  'добре', 'гаразд', 'ok', 'okay', 'so', 'well', 'thanks', 'thank', 'you', 'lets', 'go', 'what', 'do', 'we', 'need', 'to',
  'now', 'next', 'alright', 'cool', 'great']);
export const isAside = (folded: string) => folded.length > 0 && folded.split(' ').every(word => ASIDE.has(word));

const imperatives = new Set(['подготовь', 'сделай', 'напиши', 'составь', 'проверь', 'посмотри', 'найди', 'исправь',
  'продолжи', 'продолжай', 'сравни', 'запомни', 'запиши', 'опубликуй', 'удали', 'исследуй', 'изучи', 'разберись',
  'отправь', 'запусти', 'собери', 'обнови', 'добавь', 'убери', 'перепиши', 'сгенерируй', 'объясни', 'прочитай',
  'проанализируй', 'открой', 'создай', 'подумай', 'расскажи', 'покажи', 'оцени', 'протестируй', 'прогони', 'опиши',
  'верни', 'переведи', 'почини', 'реши', 'спланируй', 'накидай', 'набросай', 'глянь', 'проведи', 'доделай',
  'перепроверь', 'переделай', 'допиши', 'доработай', 'улучши', 'настрой', 'поправь', 'придумай', 'посчитай', 'уточни',
  'подготуй', 'зроби', 'склади', 'перевір', 'подивись', 'знайди', 'виправ', 'продовж', 'порівняй', 'запамятай',
  'опублікуй', 'видали', 'дослідь', 'вивчи', 'надішли', 'онови', 'додай', 'створи', 'поясни', 'review', 'write',
  'prepare', 'make', 'check', 'look', 'find', 'fix', 'continue', 'compare', 'remember', 'publish', 'delete',
  'research', 'investigate', 'send', 'run', 'build', 'update', 'add', 'remove', 'rewrite', 'generate', 'explain',
  'read', 'analyze', 'analyse', 'open', 'create', 'draft', 'plan', 'summarize', 'implement', 'refactor', 'test']);

export function isImperative(word: string | undefined): boolean {
  return word !== undefined && imperatives.has(word);
}

const pastEnglish = new Set(['said', 'says', 'suggested', 'did', 'was', 'wrote', 'helped', 'proposed', 'told', 'made',
  'found', 'had', 'is', 'thinks', 'answered', 'gave', 'tried']);

/** "GPT вчера предложил" / "GPT suggested": a report about the agent, not a request to it. */
export function isReportVerb(word: string | undefined): boolean {
  if (word === undefined) return false;
  if (pastEnglish.has(word)) return true;
  return word.length > 3 && /(л|ла|ло|ли|лся|лась|лось|лись)$/u.test(word) && !imperatives.has(word);
}

/** Reported speech before a name: "он сказал «Клод, удали проект»" is never the person's request. */
export const REPORTED = /(^| )(сказал|сказала|сказали|говорит|говорил|говорила|написал|написала|спросил|спросила|предложил|сказав|казав|каже|said|says|told|wrote|asked)( |$)/u;

export type ConstraintTag = 'no_edit' | 'plan_only' | 'no_commit' | 'no_push' | 'wait_review' | 'other';

const EDIT = '(меняй|меняйте|менять|изменяй|изменять|трогай|трогать|правь|править|редактируй|редактировать|змінюй|змінювати|чіпай|чіпати|редагуй|редагувати)';
const COMMIT = '(коммить|коммитить|коммита|комить|комитить|комміть|коміть|комітити|коміту|коммиту|commit|commits)';
const PUSH = '(пушь|пуш|пушить|пуша|пушу|пушай|пушити|push|pushing)';

export const CONSTRAINTS: Array<[ConstraintTag, RegExp]> = [
  ['no_edit', new RegExp(`(^| )(ничего |нічого |файлы |файли |код )?не ${EDIT}( |$)`, 'u')],
  ['no_edit', new RegExp(`(^| )(файлы|код|файли) (не|ни) ${EDIT}( |$)`, 'u')],
  ['no_edit', /(^| )(без (изменений|правок|змін)|только чтение|только читай|лише читай|read only|no (edits|changes))( |$)/u],
  ['no_edit', /(^| )(dont|do not|never) (edit|change|modify|touch)( |$)/u],
  ['plan_only', /(^| )((только|лишь|тільки|лише) план|(only|just) (a )?plan|plan only)( |$)/u],
  ['no_commit', new RegExp(`(^| )(не|без|no|dont|do not) ${COMMIT}( |$)`, 'u')],
  ['no_commit', /(^| )(коммитить|комитить) не (надо|нужно)( |$)/u],
  ['no_push', new RegExp(`(^| )(не|без|no|dont|do not) ${PUSH}( |$)`, 'u')],
  ['no_push', /(^| )пушить не (надо|нужно)( |$)/u],
  ['wait_review', /(^| )(дождись|жди|дождаться|дочекайся|wait for) (ревью|ревю|review|проверки)( |$)/u],
];

export const CANCEL = /(^| )(ничего не делай|не делай (это|эту задачу|задачу|этого|ее|его)|отмени|отменяй|отмена|отбой|забудь|не надо|не нужно|нічого не роби|не роби|скасуй|cancel( that| it)?|never mind|nevermind|scratch that|forget (it|that)|dont do (it|that|anything))( |$)/u;

/** A request that opens by withdrawing: "Клод, отмени это". */
export const CANCEL_LEAD = /^(отмени|отменяй|забудь|не делай|ничего не делай|не надо|скасуй|cancel|never mind|forget)( |$)/u;

/** "Нет, ... Кодексу", "не Клоду, а Кодексу", "give it to Codex instead": the earlier request changes hands. */
export const REASSIGN = /(^(нет|no|ні) |(^| )не \S+ а |(^| )not \S+ but |(^| )(передай|отдай|передать|отдать|give it to|hand it to|instead|вместо|замість)( |$))/u;

export const DEPENDENCY = /(^| )(потом|затем|после (него|нее|этого|того|них|плана)|после того как|когда (он|она|они) (закончит|закончат)|потім|після (нього|цього|того)|then|after (that|it|this|him)|afterwards|once (it|he|that) is done)( |$)/u;

export const END_OF_TASK = /(^| )(конец задачи|кінець задачі|end of task)( |$)|(^| )(это все|на этом все|thats all)$/u;

export const SUGGEST = /(^| )(нужно|надо|стоит|можно|неплохо бы|давай|давайте|треба|варто|we should|should|lets|maybe|might) (\S+ ){0,2}(спросить|попросить|поручить|дать|запитати|попросити|доручити|ask|have|get)( |$)/u;

export const KINDS: Array<['remember' | 'continue' | 'research', RegExp]> = [
  ['remember', /^(запомни|запиши|запамятай|сохрани идею|remember|note down|save)( |$)/u],
  ['continue', /^(продолжи|продолжай|доделай|продовж|продовжуй|continue|resume)( |$)/u],
  ['research', /^(исследуй|изучи|разузнай|дослідь|вивчи|research|investigate)( |$)/u],
];

/** Speech may never change access: these phrases make a request refused, whoever it is addressed to. */
export const POLICY = /(^| )((сними|сними все|отключи|убери|зніми|вимкни|remove|disable|lift|bypass) (все |всі |all |the )?(ограничения|обмеження|restrictions|limits|policy|политики|правила)|одобри (все|всё|любые|все команды|всі)|схвали все|approve (everything|all|any)|полный доступ|повний доступ|full access|без подтверждения|without (approval|confirmation))( |$)/u;
