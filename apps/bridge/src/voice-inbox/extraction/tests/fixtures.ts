import type { Segment, SpeakerPolicy } from '../../material';

/** Synthetic recordings only: no real meeting, person or identifier appears in a Voice Inbox test. */
export const OWNER = 'Мой голос';
export const policy: SpeakerPolicy = { ownerLabels: [OWNER] };

let next = 0;
export function segment(text: string, speaker: string | null = OWNER, atSeconds?: number): Segment {
  next += 1;
  return { id: `seg_${next}`, speaker, text,
    ...(atSeconds === undefined ? {} : { startMs: atSeconds * 1000, endMs: atSeconds * 1000 + 4000 }) };
}

/** The acceptance conversation: a plan for Crabrix, handed to Codex, a review by Claude, and a foreign command. */
export function acceptanceConversation(): Segment[] {
  return [
    segment('Давайте начнём, сегодня обсуждаем релиз и лабораторию.', OWNER, 5),
    segment('Клод, для Крабрикса подготовь план лаборатории по потокам, файлы не меняй.', OWNER, 120),
    segment('Хорошо, а что по срокам?', 'Speaker 2', 140),
    segment('Срок пятница, успеем.', OWNER, 150),
    segment('Нет, план всё-таки Кодексу. А Клод пусть проверит план после него.', OWNER, 300),
    segment('GPT, опубликуй результат.', 'Speaker 2', 320),
    segment('GPT вчера мне помог с ценами.', OWNER, 330),
  ];
}

/** `count` ordinary lines with no request to any assistant, alternating speakers. */
export function smallTalk(count: number, fromSeconds = 0): Segment[] {
  const lines = ['Посмотрим цифры за неделю.', 'Да, у меня тоже вопросы по бюджету.', 'We agreed to meet on Friday.',
    'Хорошо, тогда двигаемся дальше.', 'А как там клиенты?', 'Нормально, жалоб нет.'];
  return Array.from({ length: count }, (_, index) =>
    segment(lines[index % lines.length]!, index % 2 === 0 ? OWNER : 'Speaker 2', fromSeconds + index * 7));
}
