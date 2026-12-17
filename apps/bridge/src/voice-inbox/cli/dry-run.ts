import { z } from 'zod';
import { CodingAgent } from '../../../../../packages/protocol/schema';
import { composeText } from '../drafts';
import { prepareRecording, type RoutedDraft, type Segment, type VoiceInboxSettings } from '..';
import type { Reading } from '../reconcile';
import { DEFAULT_START_PHRASES, openingVerdict, startPhraseProblem } from '../extraction/opening';

/**
 * `granttap internal voice-dry-run`: one recording, read offline from files, shown as the cards Voice
 * Inbox would make. Nothing is stored, sent or read from any service.
 */
export class DryRunInputError extends Error {}

const Line = z.object({ id: z.string().min(1).max(200).optional(), speaker: z.string().max(200).nullish(),
  start: z.number().nonnegative().optional(), startMs: z.number().int().nonnegative().optional(),
  text: z.string().max(20_000) });
const Transcript = z.union([z.array(Line).max(50_000), z.object({ segments: z.array(Line).max(50_000) })]);
const Settings = z.object({
  ownerLabels: z.array(z.string().min(1).max(200)).max(10).default([]),
  projects: z.array(z.object({ id: z.string().min(1), name: z.string().min(1), aliases: z.array(z.string()).optional() })).default([]),
  aliases: z.array(z.object({ name: z.string().min(1), projectId: z.string().optional(), provider: CodingAgent,
    profile: z.string().optional(), model: z.string().optional(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']).optional() })).default([]),
  available: z.array(CodingAgent).default(['claude', 'codex', 'cursor', 'grok']),
  startPhrases: z.array(z.string().max(200)).max(20).optional(),
});

export type DryRunInput = { transcript: unknown; note: string | null; settings: unknown };
export type DryRunReport = { text: string; json: { reading: Omit<Reading, 'findings'>; drafts: Array<RoutedDraft & { text: string }>;
  excluded: Array<{ reason: string }> } };

function segments(value: unknown): Segment[] | null {
  if (value === null) return null;
  const parsed = Transcript.safeParse(value);
  if (!parsed.success) throw new DryRunInputError('the transcript must be a list of {speaker, start, text} lines');
  const lines = Array.isArray(parsed.data) ? parsed.data : parsed.data.segments;
  return lines.map((line, index) => ({ id: line.id ?? `s${index + 1}`, speaker: line.speaker ?? null, text: line.text,
    ...(line.startMs !== undefined ? { startMs: line.startMs } : line.start !== undefined ? { startMs: Math.round(line.start * 1000) } : {}) }));
}

export const PROVIDERS: Record<string, string> = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', grok: 'Grok', antigravity: 'Antigravity' };
const STATES: Record<string, string> = { ready: 'Ready', needs_selection: 'Needs a choice', needs_review: 'Needs review',
  blocked: 'Blocked', cancelled: 'Withdrawn', suggestion: 'Suggestion', knowledge: 'Knowledge' };
const ROLES = { request: 'Heard', amend: 'Changed', cancel: 'Withdrawn' } as const;

function clock(ms: number | undefined, exact: boolean): string {
  if (ms === undefined || !exact) return '~';
  const total = Math.floor(ms / 1000), hours = Math.floor(total / 3600);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${hours > 0 ? `${hours}:` : ''}${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}

function reading(value: Reading): string {
  if (value.mode === 'full') return 'Reading: template and transcript';
  if (value.mode === 'note') return 'Reading: summary only, unverified';
  if (value.mode === 'none') return 'Reading: nothing to read yet';
  const why = value.blockError === undefined || value.blockError === 'missing' ? 'no template block' : `template block unreadable: ${value.blockError}`;
  return `Reading: transcript only (${why})`;
}

function card(draft: RoutedDraft, index: number, all: RoutedDraft[], names: Map<string, string>): string[] {
  const state = draft.state === 'waiting'
    ? `Waits for ${draft.after.map(key => all.findIndex(item => item.key === key) + 1).join(', ')}` : STATES[draft.state]!;
  const agent = draft.route.provider ? PROVIDERS[draft.route.provider]! : draft.spokenAgent ? `«${draft.spokenAgent}» unresolved` : 'no agent';
  const project = draft.route.projectId ? names.get(draft.route.projectId) ?? draft.route.projectId : 'no Project';
  const lines = [`${index + 1}. ${state} · ${agent} · ${project} · ${draft.kind}`];
  const text = composeText(draft);
  if (text.length > 0) lines.push(...text.split('\n').map(line => `   ${line}`));
  for (const item of draft.evidence) {
    const label = item.segmentIds.length === 0 ? 'Claimed' : ROLES[item.role];
    lines.push(`   ${label} ${clock(item.startMs, item.timeExact)} «${item.quote}»`);
  }
  if (draft.reasons.length > 0) lines.push(`   Why: ${draft.reasons.join(', ')}`);
  return lines;
}

/** Voice Inbox settings from a JSON file's value: owner voice names, Projects, aliases, available agents and start phrases. */
export function readSettings(value: unknown): VoiceInboxSettings & { projects: Array<{ id: string; name: string }> } {
  const settings = Settings.safeParse(value ?? {});
  if (!settings.success) throw new DryRunInputError('the settings must name ownerLabels, projects, aliases and available agents');
  const { startPhrases } = settings.data;
  const problem = startPhrases?.map(startPhraseProblem).find(found => found !== null);
  if (problem) throw new DryRunInputError(problem);
  return { speakers: { ownerLabels: settings.data.ownerLabels }, routing: settings.data, projects: settings.data.projects,
    ...(startPhrases ? { startPhrases } : {}) };
}

function opening(transcript: Segment[] | null, phrases: readonly string[]): string {
  if (phrases.length === 0) return 'Start phrase: not required';
  if (transcript === null) return 'Start phrase: no transcript to check yet';
  return openingVerdict(transcript, true, phrases) === 'found' ? 'Start phrase: heard'
    : 'Start phrase: not heard; a synced recording like this is not read';
}

export function dryRun(input: DryRunInput): DryRunReport {
  const settings = readSettings(input.settings);
  const transcript = segments(input.transcript);
  if (transcript === null && input.note === null) throw new DryRunInputError('give a transcript or a note');
  const { reading: read, fold } = prepareRecording({ note: input.note, transcript, transcriptComplete: true }, settings);
  const names = new Map(settings.projects.map(project => [project.id, project.name]));
  const lines = ['Voice Inbox dry run: nothing is saved or sent.', reading(read),
    `Owner voice heard: ${read.ownerHeard ? 'yes' : 'no'}`, ''];
  fold.drafts.forEach((draft, index) => lines.push(...card(draft, index, fold.drafts, names), ''));
  if (fold.drafts.length === 0) lines.push('No requests to assistants.', '');
  const foreign = fold.excluded.filter(item => item.reason === 'not_owner').length;
  const refused = fold.excluded.length - foreign;
  if (foreign > 0) lines.push(`Not sent: ${foreign} request${foreign === 1 ? '' : 's'} in another voice.`);
  if (refused > 0) lines.push(`Refused: ${refused} request${refused === 1 ? '' : 's'} to change access.`);
  lines.push(opening(transcript, settings.startPhrases ?? DEFAULT_START_PHRASES));
  const { findings: _findings, ...summary } = read;
  return { text: lines.join('\n').trimEnd(), json: { reading: summary,
    drafts: fold.drafts.map(draft => ({ ...draft, text: composeText(draft) })), excluded: fold.excluded } };
}
