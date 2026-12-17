import { speakerStatus, type RecordingMaterial, type SpeakerPolicy } from '../material';
import { scanTranscript } from '../extraction/scan';
import { readTaskBlock, type BlockError } from './block';
import { reconcile, type Finding } from './merge';

export type { Finding, FindingSource } from './merge';
export { BEGIN_MARKER, END_MARKER, readTaskBlock, type BlockError, type EventKind, type TaskEvent } from './block';

/**
 * How much of a recording could be checked: `full` compares the template with the transcript,
 * `transcript` scans the words alone (no template, or a broken one), `note` has only the summary's
 * unverified claims, `none` has nothing yet.
 */
export type ReadingMode = 'full' | 'transcript' | 'note' | 'none';
/** `ownerHeard`: some segment carries the person's own voice profile, so unlabelled voices are someone else. */
export type Reading = { mode: ReadingMode; blockError?: BlockError; findings: Finding[]; ownerHeard: boolean };

/** `loose`: the recording opened with the start phrase, so commands said freely are read too. */
export function readRecording(material: RecordingMaterial, policy: SpeakerPolicy, options: { loose?: boolean } = {}): Reading {
  const block = material.note === null ? null : readTaskBlock(material.note);
  const events = block?.status === 'ok' ? block.events : null;
  const segments = material.transcript && material.transcript.length > 0 ? material.transcript : null;
  const mode: ReadingMode = segments ? (events ? 'full' : 'transcript') : events ? 'note' : 'none';
  const failed = block?.status === 'error' ? { blockError: block.error } : {};
  const ownerHeard = segments?.some(segment => speakerStatus(segment.speaker, policy) === 'owner') ?? false;
  if (mode === 'none') return { mode, findings: [], ownerHeard, ...failed };
  const findings = reconcile(events, segments ? scanTranscript(segments, policy, options) : [], segments, policy);
  if (segments && !material.transcriptComplete) for (const finding of findings) finding.issues.push('transcript_incomplete');
  return { mode, findings, ownerHeard, ...failed };
}
