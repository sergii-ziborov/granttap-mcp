import { prepareRecording, type Segment } from '../..';
import { policy } from '../../extraction/tests/fixtures';
import { emptyState, type VoiceInboxState } from '../records';

export const projects = [{ id: 'p_crabrix', name: 'Crabrix', aliases: ['Крабрикс'] }, { id: 'p_sweep', name: 'SweepLoom' }];
export const settings = { speakers: policy, routing: { aliases: [], available: ['claude', 'codex'] as const, projects } };

export function routed(transcript: Segment[], note: string | null = null) {
  return prepareRecording({ note, transcript, transcriptComplete: true }, settings).fold;
}

/** An inbox with a connected source under epoch `e1`. */
export function connected(): VoiceInboxState {
  const state = emptyState();
  state.source = { id: 'src-1', ownerAccount: 'acct-1', externalAccountHash: null, importer: 'mac-1', epoch: 'e1',
    enabled: true, baseline: { at: 0, ids: [] }, cursor: null, lastSuccessAt: null, health: { status: 'ok', failures: 0 } };
  return state;
}

let counter = 0;
export const ids = () => `vd_${(++counter).toString(16).padStart(16, '0')}`;
export const operations = () => `vo_${(++counter).toString(16).padStart(32, '0')}`;
