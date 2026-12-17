#!/usr/bin/env -S npx tsx
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { DryRunInputError, readSettings } from '../../voice-inbox/cli/dry-run';
import { disconnectSource, summary } from '../../voice-inbox/cli/plaud';
import { finishConnect, localInbox, routingSettings } from '../../voice-inbox/service';
import { plaudToolCall } from '../../voice-inbox/source/plaud/connection';
import { plaudSource } from '../../voice-inbox/source/plaud/importer';
import { signIn } from '../../voice-inbox/source/plaud/oauth';
import { VaultError } from '../../voice-inbox/store';
import { createSync } from '../../voice-inbox/sync';

const usage = `Usage: granttap internal voice-plaud <connect|sync|status|disconnect>
       [--owner <voice profile name>]... [--start-phrase <words>]... [--settings <file.json>] [--show]
connect     sign in to PLAUD in the browser; the sign-in is kept in the Keychain
sync        one pass: the first records what already exists, later ones turn new recordings that open with
            a start phrase into cards (default phrases: "GrantTap, tasks", "Задачи для агентов" and the like)
status      the source, recordings and cards; --show adds each card's text
disconnect  forget the sign-in and stop reading; cards stay
`;

function fail(message: string, code = 1): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

const args = process.argv.slice(2);
const command = args[0];
const owners: string[] = [], phrases: string[] = [];
let settingsPath: string | undefined, show = false;
for (let index = 1; index < args.length; index += 1) {
  const flag = args[index], value = args[index + 1];
  if (flag === '--show') { show = true; continue; }
  if (!['--owner', '--start-phrase', '--settings'].includes(flag ?? '') || value === undefined) fail(usage, 2);
  if (flag === '--owner') owners.push(value); else if (flag === '--start-phrase') phrases.push(value); else settingsPath = value;
  index += 1;
}
if (!['connect', 'sync', 'status', 'disconnect'].includes(command ?? '')) fail(usage, 2);
if (process.platform !== 'darwin') fail('Voice Inbox keeps the PLAUD sign-in in the macOS Keychain; this computer has none.');

const { vault, secrets } = localInbox();
const signal = new AbortController().signal;

function settings() {
  // Without flags, what the owner's phone set up for this inbox.
  if (!settingsPath && owners.length === 0 && phrases.length === 0) return routingSettings(vault.read().settings);
  let value: Record<string, unknown> = {};
  if (settingsPath) {
    try { value = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>; } catch { fail('The settings file could not be read.', 2); }
  }
  if (owners.length > 0) value.ownerLabels = owners;
  if (phrases.length > 0) value.startPhrases = phrases;
  try { return readSettings(value); } catch (error) {
    if (error instanceof DryRunInputError) fail(`The settings were refused: ${error.message}.`, 2);
    throw error;
  }
}

async function connect(): Promise<void> {
  await signIn(secrets, url => {
    process.stderr.write(`Sign in to PLAUD in the browser. If it did not open, visit:\n${url.href}\n`);
    spawn('open', [url.href], { stdio: 'ignore', detached: true }).unref();
  });
  const outcome = await finishConnect(localInbox(), Date.now(), signal);
  if (outcome === 'other_account') fail('Another PLAUD account is connected to this inbox. Run disconnect first.');
  process.stdout.write(outcome === 'connected'
    ? 'PLAUD is connected. The first sync records the recordings that already exist; later ones become cards.\n'
    : 'PLAUD is connected again.\n');
}

async function sync(): Promise<void> {
  const chosen = settings();
  const tools = plaudToolCall(secrets);
  const result = await createSync({ source: plaudSource(tools.call, { clock: Date.now }), vault, settings: () => chosen,
    clock: Date.now }).pass().finally(() => tools.close());
  process.stdout.write(`Pass: ${result.status}, ${result.discovered} new recordings, ${result.read} read.\n`);
}

try {
  if (command === 'connect') await connect();
  else if (command === 'sync') await sync();
  else if (command === 'disconnect') {
    secrets.remove();
    vault.update(state => ({ changed: disconnectSource(state), value: null }));
    process.stdout.write('PLAUD is disconnected here. Its access can also be revoked in PLAUD.\n');
  }
  if (command !== 'disconnect') {
    const names = new Map(settings().routing.projects.map(project => [project.id, project.name] as const));
    process.stdout.write(`${summary(vault.read(), names, show).join('\n')}\n`);
  }
} catch (error) {
  if (error instanceof VaultError) fail(`The Voice Inbox state could not be used: ${error.message}.`);
  fail(`The PLAUD ${command} did not finish (${(error as Error).name}).`);
}
