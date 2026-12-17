import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dryRun, DryRunInputError } from '../dry-run';
import { acceptanceConversation, OWNER } from '../../extraction/tests/fixtures';

const transcript = acceptanceConversation().map(item => ({ speaker: item.speaker, start: (item.startMs ?? 0) / 1000, text: item.text }));
const settings = { ownerLabels: [OWNER], projects: [{ id: 'p_crabrix', name: 'Crabrix', aliases: ['Крабрикс'] }] };

test('the dry run prints the acceptance group as the person would see it, and says nothing was sent', () => {
  const report = dryRun({ transcript, note: null, settings });
  assert.match(report.text, /^Voice Inbox dry run: nothing is saved or sent\.$/m);
  assert.match(report.text, /^Reading: transcript only \(no template block\)$/m);
  assert.match(report.text, /^1\. Ready · Codex · Crabrix · new$/m);
  assert.match(report.text, /^2\. Waits for 1 · Claude · Crabrix · new$/m);
  assert.match(report.text, /^ {3}Heard 02:00 «Клод, для Крабрикса подготовь план лаборатории по потокам, файлы не меняй\.»$/m);
  assert.match(report.text, /^ {3}Changed 05:00 «Нет, план всё-таки Кодексу\.»$/m);
  assert.match(report.text, /^Not sent: 1 request in another voice\.$/m);
  assert.match(report.text, /^Start phrase: not heard; a synced recording like this is not read$/m);
  assert.equal(report.json.drafts.length, 2);
});

test('the dry run says whether the recording opens with the start phrase, and refuses one too short', () => {
  const opened = [{ speaker: OWNER, start: 1, text: 'Задачи для агентов.' }, ...transcript];
  assert.match(dryRun({ transcript: opened, note: null, settings }).text, /^Start phrase: heard$/m);
  const own = dryRun({ transcript, note: null, settings: { ...settings, startPhrases: ['Давайте начнём'] } });
  assert.match(own.text, /^Start phrase: heard$/m);
  assert.match(dryRun({ transcript, note: null, settings: { ...settings, startPhrases: [] } }).text, /^Start phrase: not required$/m);
  assert.throws(() => dryRun({ transcript, note: null, settings: { ...settings, startPhrases: ['Ок'] } }), /at least 6 letters/);
});

test('input that is not a transcript is refused with a reason, before anything is read', () => {
  assert.throws(() => dryRun({ transcript: { rows: [] }, note: null, settings }), DryRunInputError);
  assert.throws(() => dryRun({ transcript, note: null, settings: { ownerLabels: 'me' } }), DryRunInputError);
  assert.throws(() => dryRun({ transcript: null, note: null, settings }), /transcript or a note/);
  const noteOnly = dryRun({ transcript: null, settings: { ownerLabels: [] },
    note: 'GRANTTAP_TASKS_V1_BEGIN\n{"version":1,"events":[{"id":"e1","kind":"new","quote":"Клод, проверь","agent":"Клод"}]}\nGRANTTAP_TASKS_V1_END' });
  assert.match(noteOnly.text, /^1\. Blocked · Claude · no Project · new$/m);
  assert.match(noteOnly.text, /^ {3}Why: unverified_note, project_unresolved$/m);
  assert.match(noteOnly.text, /^ {3}Claimed ~ «Клод, проверь»$/m);
  assert.match(noteOnly.text, /^Start phrase: no transcript to check yet$/m);
});

test('the internal command reads the files, prints the cards or JSON, and exits non-zero on bad input', t => {
  const directory = mkdtempSync(join(tmpdir(), 'voice-dry-run-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 't.json'), JSON.stringify({ segments: transcript }));
  writeFileSync(join(directory, 's.json'), JSON.stringify(settings));
  const entry = join(import.meta.dirname, '../../../bin/runtime/voice-dry-run.ts');
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', entry, ...args], { encoding: 'utf8' });
  const printed = run('--transcript', join(directory, 't.json'), '--settings', join(directory, 's.json'));
  assert.equal(printed.status, 0, printed.stderr);
  assert.match(printed.stdout, /1\. Ready · Codex · Crabrix · new/);
  const json = run('--transcript', join(directory, 't.json'), '--owner', OWNER, '--json');
  assert.equal(JSON.parse(json.stdout).drafts.length, 2);
  const bad = run('--transcript', join(directory, 'missing.json'));
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /could not be read/);
  assert.equal(run('--wat').status, 2);
});
