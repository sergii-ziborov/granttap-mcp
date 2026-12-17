#!/usr/bin/env -S npx tsx
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configDir } from '../../config/runtime/paths';
import { DryRunInputError, readSettings } from '../../voice-inbox/cli/dry-run';
import { connectSource, disconnectSource, summary } from '../../voice-inbox/cli/plaud';
import { plaudToolCall } from '../../voice-inbox/source/plaud/connection';
import { plaudSource } from '../../voice-inbox/source/plaud/importer';
import { signIn } from '../../voice-inbox/source/plaud/oauth';
import { keychainSecretStore } from '../../voice-inbox/source/plaud/secrets';
import { keychainKeyStore, openVault, VaultError } from '../../voice-inbox/store';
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

const vault = openVault(join(configDir(), 'voice-inbox', 'plaud.json'), keychainKeyStore('voice-inbox-plaud'));
const secrets = keychainSecretStore('plaud-default');
const signal = new AbortController().signal;

function settings() {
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
  const tools = plaudToolCall(secrets);
  const user = await tools.call('get_current_user', {}, signal).finally(() => tools.close()) as { id?: unknown } | undefined;
  if (typeof user?.id !== 'string') fail('PLAUD did not say which account this is.');
  const accountHash = createHash('sha256').update(`plaud:${user.id}`).digest('hex');
  const outcome = vault.update(state => {
    const result = connectSource(state, { accountHash, now: Date.now(), epoch: randomBytes(8).toString('hex') });
    return { changed: result !== 'other_account', value: result };
  });
  if (outcome === 'other_account') {
    secrets.remove();
    fail('Another PLAUD account is connected to this inbox. Run disconnect first.');
  }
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
    const names = new Map(settingsPath ? settings().projects.map(project => [project.id, project.name]) : []);
    process.stdout.write(`${summary(vault.read(), names, show).join('\n')}\n`);
  }
} catch (error) {
  if (error instanceof VaultError) fail(`The Voice Inbox state could not be used: ${error.message}.`);
  fail(`The PLAUD ${command} did not finish (${(error as Error).name}).`);
}
