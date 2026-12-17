import { foldWord } from './extraction/text';

/**
 * What a source gives Voice Inbox about one recording, whatever the source is (PLAUD, a pasted text, a
 * file): the summary note, if any, and the transcript as speaker-labelled segments. The text is held in
 * memory while one recording is read; only short evidence quotes and drafts are ever stored.
 */
export type Segment = {
  /** Stable within one transcript version: the source's segment id or its position. */
  id: string;
  /** The label exactly as the transcript gives it; null when there is none. */
  speaker: string | null;
  startMs?: number;
  endMs?: number;
  text: string;
};

export type RecordingMaterial = {
  note: string | null;
  transcript: Segment[] | null;
  /** False when the source said the transcript was cut short or only partly returned. */
  transcriptComplete: boolean;
};

/** Which transcript speakers are the person: the exact names of their voice profiles, never "Speaker 1". */
export type SpeakerPolicy = { ownerLabels: readonly string[] };

export type SpeakerStatus = 'owner' | 'other' | 'unlabeled';

const generic = /^(speaker|спикер|говорящий|говорець|мовець|участник|учасник|unknown|неизвестный|невідомий|s)\s*\d*$/u;

export function speakerStatus(label: string | null, policy: SpeakerPolicy): SpeakerStatus {
  const folded = foldWord(label ?? '');
  if (folded.length === 0 || generic.test(folded)) return 'unlabeled';
  return policy.ownerLabels.some(owner => foldWord(owner) === folded) ? 'owner' : 'other';
}
