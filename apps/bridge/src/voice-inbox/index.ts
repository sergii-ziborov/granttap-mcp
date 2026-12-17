import type { RecordingMaterial, SpeakerPolicy } from './material';
import { foldDrafts, settle } from './drafts';
import { DEFAULT_START_PHRASES, withoutStartPhrase } from './extraction/opening';
import { readRecording, type Reading } from './reconcile';
import { routeFold, type RoutedFold, type RoutingContext } from './routing';

export type { RecordingMaterial, Segment, SpeakerPolicy, SpeakerStatus } from './material';
export { speakerStatus } from './material';
export { readRecording, type Finding, type Reading, type ReadingMode } from './reconcile';
export { composeText, redact, type DraftState, type VoiceDraft } from './drafts';
export { aliasConflicts, routeFold, type AgentAlias, type ProjectEntry, type RoutedDraft, type RoutedFold,
  type RoutingContext } from './routing';

/**
 * What the person set up: whose voice counts, the names they use, the Projects and agents allowed.
 * `startPhrases`: a synced recording is read only when it opens with one; missing means the defaults, empty means every recording.
 */
export type VoiceInboxSettings = { speakers: SpeakerPolicy; routing: RoutingContext; startPhrases?: readonly string[] };

/**
 * One recording from material to routed drafts, without any side effect: no file is written, nothing is
 * sent. A start phrase in the opening is cut out first, and then commands said freely count too. The importer
 * stores the result; the dry run prints it.
 */
export function prepareRecording(material: RecordingMaterial, settings: VoiceInboxSettings): { reading: Reading; fold: RoutedFold } {
  const heard = withoutStartPhrase(material, settings.startPhrases ?? DEFAULT_START_PHRASES);
  // With no voice set up, whoever said the start phrase is taken as the owner, and every card says so.
  const assumed = settings.speakers.ownerLabels.length === 0 && heard.opener !== null;
  const speakers = assumed ? { ...settings.speakers, ownerLabels: [heard.opener!] } : settings.speakers;
  const reading = readRecording(heard.material, speakers, { loose: heard.opened });
  const fold = routeFold(foldDrafts(reading), settings.routing);
  if (assumed) {
    for (const draft of fold.drafts) {
      draft.reasons.push('owner_assumed');
      draft.state = settle(draft);
    }
  }
  return { reading, fold };
}
