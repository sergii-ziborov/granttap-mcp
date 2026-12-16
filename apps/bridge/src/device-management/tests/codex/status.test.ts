import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installedProvider, reportedAuthentication } from '../../provider-command';

test('Codex sign-in requires a provider response; a successful shim exit alone is unknown', async t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-codex-status-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const windows = process.platform === 'win32';
  const script = join(root, 'status.js');
  const command = join(root, windows ? 'codex.cmd' : 'codex');
  if (windows) writeFileSync(command, '@echo off\r\n"%_prog%" "%dp0%\\status.js" %*\r\n');
  const shell = windows ? script : command;
  const answer = (output: string, exitCode: number) => {
    const source = [
      ...(windows ? [] : ['#!' + process.execPath]),
      'process.stderr.write(' + JSON.stringify(output) + ');',
      'process.exit(' + exitCode + ');',
    ].join('\n');
    writeFileSync(shell, source, { mode: 0o755 });
    return reportedAuthentication('codex', command);
  };
  assert.equal(await answer('Codex launcher', 0), 'unknown');
  assert.equal(await answer('Not logged in\r\n', 0), 'signed-out');
  assert.equal(await answer('Not logged in\r\n', 1), 'signed-out');
  assert.equal(await answer('Logged in using ChatGPT\r\n', 0), 'signed-in');
  assert.equal(await answer('API key configured - ****\r\n', 0), 'unknown');
  assert.equal(await answer('Missing optional dependency @openai/codex-win32-x64', 1), 'not-installed');
  assert.equal(installedProvider(root), false);
  assert.equal(await reportedAuthentication('codex', join(root, 'absent-codex')), 'not-installed');
});

test('Codex status uses the same configured profile as GrantTap runs', async t => {
  if (process.platform === 'win32') return t.skip('Profile propagation is exercised through a POSIX fixture');
  const root = mkdtempSync(join(tmpdir(), 'granttap-codex-profile-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const command = join(root, 'codex');
  const expected = join(root, 'managed-profile');
  writeFileSync(command, [
    '#!' + process.execPath,
    'const correct = process.env.CODEX_HOME === ' + JSON.stringify(expected) + ';',
    "process.stderr.write(correct ? 'Not logged in' : 'Logged in using ChatGPT');",
    'process.exit(correct ? 1 : 0);',
  ].join('\n'), { mode: 0o755 });
  assert.equal(await reportedAuthentication('codex', command, {
    ...process.env, GRANTTAP_CODEX_DIR: expected, CODEX_HOME: join(root, 'default-profile'),
  }), 'signed-out');
});
