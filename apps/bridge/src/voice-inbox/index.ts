import type { RecordingMaterial, SpeakerPolicy } from './material';
import { foldDrafts } from './drafts';
import { readRecording, type Reading } from './reconcile';
import { routeFold, type RoutedFold, type RoutingContext } from './routing';

export type { RecordingMaterial, Segment, SpeakerPolicy, SpeakerStatus } from './material';
export { speakerStatus } from './material';
export { readRecording, type Finding, type Reading, type ReadingMode } from './reconcile';
export { composeText, redact, type DraftState, type VoiceDraft } from './drafts';
export { aliasConflicts, routeFold, type AgentAlias, type ProjectEntry, type RoutedDraft, type RoutedFold,
  type RoutingContext } from './routing';

/** What the person set up: whose voice counts, the names they use, the Projects and agents allowed. */
export type VoiceInboxSettings = { speakers: SpeakerPolicy; routing: RoutingContext };

/**
 * One recording from material to routed drafts, without any side effect: no file is written, nothing is
 * sent. The importer stores the result; the dry run prints it.
 */
export function prepareRecording(material: RecordingMaterial, settings: VoiceInboxSettings): { reading: Reading; fold: RoutedFold } {
  const reading = readRecording(material, settings.speakers);
  return { reading, fold: routeFold(foldDrafts(reading), settings.routing) };
}
