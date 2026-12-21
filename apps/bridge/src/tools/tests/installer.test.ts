import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INSTALLERS, installSupported, installTool, installerArgv } from '../installer';

const mac = { platform: 'darwin' as const, env: {}, exists: (path: string) => ['/bin/sh', '/bin/bash', '/usr/bin/curl'].includes(path) };

test('each agent installs from its vendor\'s own address, fetched whole before it runs', () => {
  for (const [agent, installer] of Object.entries(INSTALLERS)) {
    assert.match(installer.script, /^https:\/\/(claude\.ai|chatgpt\.com|cursor\.com|x\.ai|antigravity\.google|code\.kimi\.com)\//, agent);
    assert.match(installer.powershell, /^https:\/\/(claude\.ai|chatgpt\.com|cursor\.com|x\.ai|antigravity\.google|code\.kimi\.com)\//, agent);
  }
  assert.deepEqual(installerArgv('antigravity', mac), ['/bin/sh', '-c',
    `set -e; s="$(curl -fsSL 'https://antigravity.google/cli/install.sh')"; printf '%s\\n' "$s" | /bin/bash`]);
  assert.match(installerArgv('codex', mac)![2]!, /\| \/bin\/sh$/, 'Codex\'s installer is a POSIX sh script');
  const windows = { platform: 'win32' as const, env: { SystemRoot: 'C:\\Windows' },
    exists: (path: string) => path === 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' };
  assert.deepEqual(installerArgv('cursor', windows), ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', 'irm \'https://cursor.com/install?win32=true\' | iex']);
});

test('Install is offered only for a missing agent this computer can install', () => {
  assert.equal(installSupported('cursor', false, mac), true);
  assert.equal(installSupported('cursor', true, mac), false, 'an installed agent is updated, not installed');
  assert.equal(installSupported('cursor', false, { ...mac, exists: path => !path.endsWith('/curl') }), false, 'no curl, no Node');
  const noCurl = { ...mac, node: '/opt/node/bin/node', exists: (path: string) => !path.endsWith('/curl') };
  const fetched = installerArgv('grok', noCurl)!;
  assert.deepEqual([fetched[0], fetched[1], fetched[3], fetched[4]], ['/opt/node/bin/node', '-e', 'https://x.ai/cli/install.sh', '/bin/bash'],
    'without curl, this Node fetches the installer whole and hands it to its shell');
  assert.equal(installSupported('cursor', false, noCurl), true);
  assert.equal(installSupported('cursor', false, { ...mac, platform: 'freebsd' }), false);
  assert.equal(installSupported('claude', false, { platform: 'win32', env: {}, exists: () => false }), false, 'no PowerShell');
});

test('an install reports the version now there, or why it is not', async () => {
  const home = mkdtempSync(join(tmpdir(), 'granttap-install-'));
  try {
    const env = { PATH: '' };
    const seen: string[][] = [];
    const installed = await installTool('antigravity', env, home, async argv => {
      seen.push(argv);
      const agy = join(home, '.local', 'bin', 'agy');
      mkdirSync(join(home, '.local', 'bin'), { recursive: true });
      writeFileSync(agy, '#!/bin/sh\necho "agy 1.2.3"\n'); chmodSync(agy, 0o755);
      return { code: 0, output: 'Installed.' };
    }, mac);
    assert.equal(seen.length, 1);
    assert.deepEqual(installed.ok, true);
    assert.equal(installed.message, 'Antigravity CLI 1.2.3 is installed.');
    assert.equal((await installTool('antigravity', env, home, async () => { throw Error('must not run'); }, mac)).message,
      'Antigravity CLI is already installed on this computer.');

    const failed = await installTool('grok', { ...env, GRANTTAP_GROK_DIR: join(home, '.grok') }, home,
      async () => ({ code: 1, output: 'curl: (6) Could not resolve host: x.ai\n' }), mac);
    assert.equal(failed.ok, false);
    assert.equal(failed.message, 'Grok CLI install failed: exited with code 1.');
    const silent = await installTool('grok', { ...env, GRANTTAP_GROK_DIR: join(home, '.grok') }, home,
      async () => ({ code: 0, output: '' }), mac);
    assert.match(silent.message, /cannot find Grok CLI where it installs/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
