import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { updateRuntime } from '../../maintenance';

function fixture(t: TestContext) {
  for (const name of ['GRANTTAP_DISABLE_AUTO_UPDATE', 'GRANTTAP_LOCAL']) {
    const old = process.env[name];
    delete process.env[name];
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const directory = mkdtempSync(join(tmpdir(), 'granttap-update-check-'));
  const root = join(directory, 'node_modules', 'granttap-mcp');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'granttap-mcp', version: '1.0.0' }));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const release = (version: string) => ({ name: 'granttap-mcp', version, dist: {
    integrity: 'sha512-' + 'a'.repeat(86) + '==', tarball: 'https://registry.npmjs.org/granttap-mcp/-/granttap-mcp-' + version + '.tgz' } });
  return { root, stateDirectory: directory, latest: async () => release('1.0.0'), release };
}

test('a checkout gives actionable commands after running tasks finish', async () => {
  await assert.rejects(updateRuntime({ root: 'C:\\source\\granttap' }),
    /tasks finish.*npm install -g granttap-mcp@latest.*granttap setup/i);
});

test('a verified current version is distinguished from a busy installer or refused release', async t => {
  const f = fixture(t);
  assert.match(await updateRuntime(f), /No newer.*1\.0\.0/);
  await assert.rejects(updateRuntime({ ...f, latest: async () => ({}) }), /verify/i);
  writeFileSync(join(f.stateDirectory, 'active.json'), JSON.stringify({ rejectedVersion: '1.1.0' }));
  await assert.rejects(updateRuntime({ ...f, latest: async () => f.release('1.1.0') }), /failed/i);
  writeFileSync(join(f.stateDirectory, 'install.lock'), '');
  await assert.rejects(updateRuntime(f), /in progress|busy/i);
});

test('service policy cannot silently select an inactive runtime', async t => {
  const f = fixture(t);
  const previous = process.env.GRANTTAP_DISABLE_AUTO_UPDATE;
  process.env.GRANTTAP_DISABLE_AUTO_UPDATE = '1';
  try { await assert.rejects(updateRuntime(f), /service configuration/i); }
  finally {
    if (previous === undefined) delete process.env.GRANTTAP_DISABLE_AUTO_UPDATE;
    else process.env.GRANTTAP_DISABLE_AUTO_UPDATE = previous;
  }
});

test('a previously selected version must still be valid and is distinguished from the running version', async t => {
  const f = fixture(t);
  const root = join(f.stateDirectory, 'versions', '1.1.0', 'node_modules', 'granttap-mcp');
  writeFileSync(join(f.stateDirectory, 'active.json'), JSON.stringify({ root, version: '1.1.0' }));
  const options = { ...f, latest: async () => f.release('1.1.0') };
  await assert.rejects(updateRuntime(options), /No MCP update was selected/);
  mkdirSync(join(root, 'bin'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'granttap-mcp', version: '1.1.0' }));
  writeFileSync(join(root, 'bin', 'granttap-mcp.mjs'), '');
  assert.match(await updateRuntime(options), /1.1.0 is selected.*Running 1.0.0.*after active tasks finish/);
});
