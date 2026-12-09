import assert from 'node:assert/strict';
import test from 'node:test';
import { executableNames, findExecutable, launchCommand, npmShimTarget } from '../launch';
import { installMethod } from '../updater';
import { passiveVersion } from '../version';
import { installedRuntime } from '../../device-management/maintenance';
import { installedProvider } from '../../device-management/provider-command';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 2026-12-08: a Windows PC (Node 24) could not sign in, check sign-in or update Claude Code and Codex
// from the phone. Each was found as npm's extensionless Git Bash script and started without a shell.

const NPM = 'C:\\Users\\Sergii\\AppData\\Roaming\\npm';
const SHIM = `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n
IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n
endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n`;
const CLI = `${NPM}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`;
const windows = (files: Record<string, string>) => ({
  platform: 'win32' as const, env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, node: 'C:\\node\\node.exe',
  exists: (path: string) => path in files, read: (path: string) => {
    if (!(path in files)) throw Error('ENOENT');
    return files[path]!;
  },
});

test('Windows looks for a bare name as .exe, .cmd, .bat and .com, never as npm\'s Git Bash script', () => {
  assert.deepEqual(executableNames('claude', 'win32'), ['claude.exe', 'claude.cmd', 'claude.bat', 'claude.com']);
  assert.deepEqual(executableNames('claude.exe', 'win32'), ['claude.exe']);
  assert.deepEqual(executableNames('claude', 'darwin'), ['claude']);
  const present = new Set([`${NPM}\\claude`, `${NPM}\\claude.cmd`, 'C:\\Users\\Sergii\\.local\\bin\\claude.exe']);
  assert.equal(findExecutable('claude', { Path: NPM }, [], 'win32', path => present.has(path)), `${NPM}\\claude.cmd`);
  assert.equal(findExecutable('claude', { Path: '' }, ['C:\\Users\\Sergii\\.local\\bin'], 'win32', path => present.has(path)),
    'C:\\Users\\Sergii\\.local\\bin\\claude.exe', 'the native installer\'s folder, off a monitor\'s PATH');
});

test('the Claude desktop app\'s alias is never taken for Claude Code', () => {
  // 2026-12-09: Windows puts a Store app's `claude.exe` alias on PATH ahead of the CLI.
  const aliases = 'C:\\Users\\Sergii\\AppData\\Local\\Microsoft\\WindowsApps';
  const present = new Set([`${aliases}\\claude.exe`, `${NPM}\\claude.cmd`]);
  assert.equal(findExecutable('claude', { Path: `${aliases};${NPM}` }, [], 'win32', path => present.has(path)), `${NPM}\\claude.cmd`);
  assert.equal(findExecutable('claude', { Path: `${aliases}\\` }, [], 'win32', path => present.has(path)), undefined,
    'the app alone is no Claude Code, so the phone offers to install it');
  assert.equal(findExecutable('claude', { PATH: '/Users/qa/Microsoft/WindowsApps' }, [], 'darwin',
    path => path === '/Users/qa/Microsoft/WindowsApps/claude'), '/Users/qa/Microsoft/WindowsApps/claude');
});

test('a bare name not on PATH is not installed, whatever the monitor\'s folder holds', () => {
  // Windows reads a folder for "executable" and ignores case: `%APPDATA%\\Claude` would have passed for `claude`.
  const folder = mkdtempSync(join(tmpdir(), 'granttap-cwd-')), previous = process.cwd();
  mkdirSync(join(folder, 'granttap-qa-agent'));
  try {
    process.chdir(folder);
    assert.equal(installedProvider('granttap-qa-agent'), false);
    assert.equal(installedProvider(undefined), false);
  } finally { process.chdir(previous); rmSync(folder, { recursive: true, force: true }); }
});

test('an npm shim runs its script under this Node, so a chat\'s text never meets a shell', () => {
  assert.equal(npmShimTarget(`${NPM}\\claude.cmd`, () => SHIM), CLI);
  assert.equal(npmShimTarget(`${NPM}\\old.cmd`, () => '@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\node_modules\\old\\bin\\old.js" %*\r\n)'),
    `${NPM}\\node_modules\\old\\bin\\old.js`);
  const prompt = 'Fix it & then "echo pwned" | more %PATH%\nsecond line';
  const host = windows({ [`${NPM}\\claude.cmd`]: SHIM, [CLI]: '' });
  assert.deepEqual(launchCommand(`${NPM}\\claude.cmd`, ['-p', prompt], host),
    { command: 'C:\\node\\node.exe', args: [CLI, '-p', prompt], options: { windowsHide: true } });
  assert.deepEqual(launchCommand(`${NPM}\\claude`, ['auth', 'login'], host).args, [CLI, 'auth', 'login'],
    'the extensionless script found on PATH is replaced by its .cmd twin');
});

test('another batch file goes through cmd.exe only with text cmd.exe gives no meaning to', () => {
  const agent = 'C:\\Users\\Sergii\\AppData\\Local\\cursor-agent\\cursor-agent.cmd';
  const host = windows({ [agent]: '@echo off\r\npowershell -File "%~dp0cursor-agent.ps1" %*\r\n' });
  assert.deepEqual(launchCommand(agent, ['status'], host), { command: 'C:\\Windows\\system32\\cmd.exe',
    args: ['/d', '/s', '/c', `"${agent} status"`], options: { windowsHide: true, windowsVerbatimArguments: true } });
  assert.throws(() => launchCommand(agent, ['-p', 'a & b'], host), /cmd\.exe cannot be given this text safely/);
  assert.throws(() => launchCommand(agent, ['line\nbreak'], host), /safely/);
  const exe = 'C:\\Users\\Sergii\\.local\\bin\\claude.exe';
  assert.deepEqual(launchCommand(exe, ['-p', 'a & b'], windows({ [exe]: '' })),
    { command: exe, args: ['-p', 'a & b'], options: { windowsHide: true } });
  assert.deepEqual(launchCommand('/usr/local/bin/claude', ['-p', 'x'], { platform: 'darwin' }),
    { command: '/usr/local/bin/claude', args: ['-p', 'x'], options: {} });
});

test('Windows install paths read like their macOS counterparts', () => {
  assert.equal(installedRuntime('C:\\Users\\Sergii\\AppData\\Roaming\\npm\\node_modules\\granttap-mcp\\'), true,
    'a Windows install of MCP can update itself');
  assert.equal(installedRuntime('/Users/me/dev/granttap-mcp/'), false);
  assert.deepEqual(installMethod(CLI), { method: 'npm', npmPrefix: 'C:/Users/Sergii/AppData/Roaming/npm',
    npmPackage: '@anthropic-ai/claude-code' });
  assert.equal(passiveVersion('C:\\Users\\Sergii\\.local\\share\\claude\\versions\\2.1.330'), '2.1.330');
});
