import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DeviceManagementSnapshot } from '../../../../../../packages/protocol/schema';
import { beginRecordedTurn } from '../../../sessions/recorded-conversations';
import { providerSignIns } from '../../../reply/process/auth-failure';
import { managementSnapshot } from '../../../device-management/maintenance';

test('device status distinguishes an installed Antigravity CLI, successful turns, and authentication refusal', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'granttap-antigravity-status-'));
  const agy = join(directory, 'agy');
  const calls = join(directory, 'calls');
  const environment = {
    GRANTTAP_CONFIG_DIR: directory, GRANTTAP_ANTIGRAVITY_BIN: agy,
    GRANTTAP_CLAUDE_BIN: process.execPath, GRANTTAP_CODEX_BIN: process.execPath,
    GRANTTAP_CURSOR_AGENT_BIN: process.execPath, GRANTTAP_GROK_BIN: process.execPath,
  };
  const previous = Object.fromEntries(Object.keys(environment).map(name => [name, process.env[name]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    providerSignIns.accepted('antigravity');
    rmSync(directory, { recursive: true, force: true });
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const writeCLI = (version: string, exit: number) => writeFileSync(agy, `#!${process.execPath}
const args = process.argv.slice(2);
if (args.length !== 1 || args[0] !== '--version') process.exit(2);
require('node:fs').appendFileSync(${JSON.stringify(calls)}, 'version\\n');
console.log('agy ${version}');
process.exit(${exit});
`, { mode: 0o755 });
  const status = async () => DeviceManagementSnapshot.parse(await managementSnapshot()).providers
    .find(provider => provider.agent === 'antigravity')!;

  assert.equal((await status()).authentication, 'not-installed');
  assert.equal(existsSync(calls), false);
  mkdirSync(agy);
  assert.equal((await status()).installed, false);
  rmSync(agy, { recursive: true });
  writeCLI('9.99.0', 1);
  assert.equal((await status()).version, undefined, 'a failed probe cannot report a version');
  writeCLI('1.5.25', 0);
  const results = await Promise.all([status(), status()]);
  for (const result of results) {
    assert.equal(result.version, '1.5.25');
    assert.equal(result.authentication, 'unknown');
    assert.equal(result.lastSuccessfulTurnAt, undefined);
  }
  assert.equal(readFileSync(calls, 'utf8'), 'version\nversion\n');

  const input = { sessionId: 'qa-agy', cwd: directory, text: 'fixture' };
  const turn = beginRecordedTurn('antigravity', input);
  turn.update('Synthetic successful answer');
  turn.finish();
  const success = (await status()).lastSuccessfulTurnAt;
  assert.ok(success && success <= Date.now());
  beginRecordedTurn('antigravity', input).finish('Fixture retry failed', 50);
  assert.equal((await status()).lastSuccessfulTurnAt, success);

  const records = join(directory, 'antigravity-conversations');
  const record = join(records, readdirSync(records).find(name => name.endsWith('.json'))!);
  const { lastSuccessfulTurnAt: _timestamp, ...legacy } = JSON.parse(readFileSync(record, 'utf8'));
  writeFileSync(record, JSON.stringify(legacy));
  const legacySuccess = (await status()).lastSuccessfulTurnAt;
  assert.ok(legacySuccess && legacySuccess <= success);
  beginRecordedTurn('antigravity', input).finish('Fixture legacy retry failed');
  assert.equal((await status()).lastSuccessfulTurnAt, legacySuccess);
  providerSignIns.refused('antigravity');
  const refused = await status();
  assert.equal(refused.authentication, 'signed-out');
  assert.equal(refused.lastSuccessfulTurnAt, legacySuccess);
});
