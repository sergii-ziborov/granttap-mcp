import type { VoiceInboxState } from '../store';
import { PROVIDERS } from './dry-run';

/**
 * The importer side of `granttap internal voice-plaud`: one PLAUD account per inbox, and a summary a
 * person can read in a terminal. Card text and quotes appear only with `--show`.
 */
export type ConnectOutcome = 'connected' | 'reconnected' | 'other_account';

export function connectSource(state: VoiceInboxState, input: { accountHash: string; now: number; epoch: string }): ConnectOutcome {
  const source = state.source;
  if (source?.externalAccountHash && source.externalAccountHash !== input.accountHash) return 'other_account';
  if (source?.externalAccountHash === input.accountHash) {
    Object.assign(source, { enabled: true, health: { status: 'ok', failures: 0 } });
    return 'reconnected';
  }
  state.source = { id: 'plaud', ownerAccount: 'local', externalAccountHash: input.accountHash, importer: 'local',
    epoch: input.epoch, enabled: true, baseline: null, cursor: null, lastSuccessAt: null, health: { status: 'ok', failures: 0 } };
  return 'connected';
}

/** Stops reading and forgets which account it was; drafts and decisions stay as history. */
export function disconnectSource(state: VoiceInboxState): boolean {
  if (!state.source) return false;
  Object.assign(state.source, { enabled: false, externalAccountHash: null });
  return true;
}

const RECORDING_STATES = [['waiting', 'waiting'], ['read', 'read'], ['skipped', 'without the start phrase'], ['stalled', 'stalled'],
  ['failed', 'failed'], ['review_only', 'review only']] as const;
const time = (at: number) => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z');

export function summary(state: VoiceInboxState, projects: Map<string, string>, show: boolean): string[] {
  const source = state.source;
  if (!source) return ['PLAUD: not connected'];
  const health = source.health;
  const lines = [`PLAUD: ${health.status}${source.enabled ? '' : ' (disconnected)'}${health.until ? `, next try ${time(health.until)}` : ''}`
    + `${source.lastSuccessAt ? `, last pass ${time(source.lastSuccessAt)}` : ''}`,
  source.baseline ? `Baseline: ${source.baseline.ids.length} recordings before ${time(source.baseline.at)} are not read`
    : 'Baseline: not taken yet; the next pass records what already exists'];
  const counts = RECORDING_STATES.map(([key, label]) => [state.recordings.filter(item => item.state === key).length, label] as const)
    .filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`);
  lines.push(`Recordings: ${counts.length > 0 ? counts.join(', ') : 'none yet'}`);
  const position = new Map(state.drafts.map((draft, index) => [draft.id, index + 1]));
  state.drafts.forEach((draft, index) => {
    const parts = [draft.state, draft.route.provider ? PROVIDERS[draft.route.provider] : draft.spokenAgent ? `«${draft.spokenAgent}»` : 'no agent',
      draft.route.projectId ? projects.get(draft.route.projectId) ?? draft.route.projectId : 'no Project', draft.kind];
    if (draft.after.length > 0) parts.push(`after ${draft.after.map(id => position.get(id) ?? '?').join(', ')}`);
    if (draft.reasons.length > 0) parts.push(draft.reasons.join(', '));
    lines.push(`${index + 1}. ${parts.join(' · ')}`);
    if (show) lines.push(...draft.text.split('\n').map(line => `   ${line}`));
  });
  return lines;
}
