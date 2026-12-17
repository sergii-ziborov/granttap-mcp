#!/usr/bin/env -S npx tsx
import { readFileSync } from 'node:fs';
import { dryRun, DryRunInputError } from '../../voice-inbox/cli/dry-run';

const usage = `Usage: granttap internal voice-dry-run --transcript <file.json> [--note <file.txt>]
       [--settings <file.json>] [--owner <voice profile name>]... [--json]
Reads one recording offline and prints the Voice Inbox cards. Nothing is saved or sent.
`;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function read(path: string, what: string): string {
  try { return readFileSync(path, 'utf8'); } catch { return fail(`The ${what} file could not be read.`); }
}

function json(path: string, what: string): unknown {
  try { return JSON.parse(read(path, what)); } catch (error) {
    if (error instanceof SyntaxError) return fail(`The ${what} file is not JSON.`);
    throw error;
  }
}

const options: { transcript?: string; note?: string; settings?: string; owners: string[]; json: boolean } = { owners: [], json: false };
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index += 1) {
  const flag = args[index], value = args[index + 1];
  if (flag === '--json') { options.json = true; continue; }
  if (!['--transcript', '--note', '--settings', '--owner'].includes(flag ?? '') || value === undefined) fail(usage);
  if (flag === '--owner') options.owners.push(value); else options[flag!.slice(2) as 'transcript' | 'note' | 'settings'] = value;
  index += 1;
}

const settings = options.settings ? json(options.settings, 'settings') as Record<string, unknown> : {};
if (options.owners.length > 0) settings.ownerLabels = options.owners;
try {
  const report = dryRun({ transcript: options.transcript ? json(options.transcript, 'transcript') : null,
    note: options.note ? read(options.note, 'note') : null, settings });
  process.stdout.write(options.json ? `${JSON.stringify(report.json, null, 2)}\n` : `${report.text}\n`);
} catch (error) {
  if (error instanceof DryRunInputError) fail(`The input was refused: ${error.message}.`);
  throw error;
}
