import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { emptyState } from '../records';
import { keychainKeyStore, memoryKeyStore, openVault, VaultError } from '../vault';

function place(t: { after: (run: () => void) => void }) {
  const directory = mkdtempSync(join(tmpdir(), 'voice-vault-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'voice-inbox', 'state.vault');
}

test('the state is written encrypted, read back whole, and nothing of it is readable on disk', t => {
  const path = place(t), keys = memoryKeyStore();
  const vault = openVault(path, keys);
  assert.deepEqual(vault.read(), emptyState(), 'no file yet: an empty inbox');
  vault.update(state => { state.recordings.push({ fileId: 'rec-secret-name', observedAt: 1, createdAt: null, state: 'waiting',
    attempts: 0, retryAt: null, readAt: null, noteHash: null, transcriptHash: null, mode: null }); return { changed: true, value: 0 }; });
  assert.equal(openVault(path, keys).read().recordings[0]!.fileId, 'rec-secret-name');
  assert.ok(!readFileSync(path, 'utf8').includes('rec-secret-name'));
});

test('a file that cannot be opened is never replaced: sends stop, history stays', t => {
  const path = place(t), keys = memoryKeyStore();
  openVault(path, keys).update(state => ({ changed: true, value: state }));
  const other = memoryKeyStore();
  other.create();
  assert.throws(() => openVault(path, other).read(), (error: unknown) => error instanceof VaultError
    && error.code === 'unreadable', 'another key');
  writeFileSync(path, '{"version":1,"nonce":"x"');
  assert.throws(() => openVault(path, keys).update(() => ({ changed: true, value: 0 })), VaultError);
  assert.equal(readFileSync(path, 'utf8'), '{"version":1,"nonce":"x"', 'left exactly as found');
  writeFileSync(path, JSON.stringify({ version: 2 }));
  assert.throws(() => openVault(path, keys).read(), (error: unknown) => error instanceof VaultError && error.code === 'newer');
});

test('a vault without its key says so instead of starting over', t => {
  const path = place(t), keys = memoryKeyStore();
  openVault(path, keys).update(() => ({ changed: true, value: 0 }));
  const lost = { persistent: true, read: () => null, create: () => { throw new Error('must not create'); } };
  assert.throws(() => openVault(path, lost).read(), (error: unknown) => error instanceof VaultError && error.code === 'key_missing');
});

test('the Keychain store keeps the key out of process arguments and reads it back', () => {
  const calls: Array<{ args: string[]; input?: string }> = [];
  let saved: string | null = null;
  const run = (args: string[], input?: string) => {
    calls.push({ args, ...(input === undefined ? {} : { input }) });
    if (args[0] === 'find-generic-password') return saved === null ? { status: 44, stdout: '' } : { status: 0, stdout: `${saved}\n` };
    saved = /-w (\S+)/.exec(input ?? '')?.[1] ?? null;
    return { status: 0, stdout: '' };
  };
  const keys = keychainKeyStore('account-1', run);
  assert.equal(keys.read(), null);
  const created = keys.create();
  assert.equal(keys.read(), created);
  assert.ok(calls.every(call => !call.args.join(' ').includes(created)), 'the key never appears in argv');
  assert.ok(calls.some(call => call.input?.includes(created)), 'it travels on stdin');
  assert.throws(() => keychainKeyStore('account-1', () => ({ status: 1, stdout: '' })).create(), VaultError);
});
