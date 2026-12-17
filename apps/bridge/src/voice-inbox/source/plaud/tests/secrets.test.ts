import assert from 'node:assert/strict';
import test from 'node:test';
import { keychainSecretStore, memorySecretStore } from '../secrets';

/** A Keychain stand-in that speaks the `security` command's interface: items by account, 44 when missing. */
function fakeKeychain() {
  const items = new Map<string, string>();
  const argv: string[][] = [];
  const run = (args: string[], input?: string) => {
    argv.push(args);
    if (args[0] === 'find-generic-password') {
      const value = items.get(args[2]!);
      return value === undefined ? { status: 44, stdout: '' } : { status: 0, stdout: `${value}\n` };
    }
    if (args[0] === 'delete-generic-password') return { status: items.delete(args[2]!) ? 0 : 44, stdout: '' };
    if (args[0] === '-i') {
      for (const line of (input ?? '').trim().split('\n')) {
        const [, account, value] = /^add-generic-password -U -a (\S+) -s "GrantTap PLAUD" -w (\S+)$/.exec(line) ?? [];
        if (!account || !value || line.length > 4000) return { status: 1, stdout: '' };
        items.set(account, value);
      }
      return { status: 0, stdout: '' };
    }
    return { status: 1, stdout: '' };
  };
  return { items, argv, run };
}

test('a long secret is kept in Keychain chunks written through stdin, never in arguments', () => {
  const keychain = fakeKeychain();
  const store = keychainSecretStore('plaud', keychain.run);
  assert.equal(store.read(), null);
  const secret = JSON.stringify({ tokens: { access_token: 'a'.repeat(5_000), refresh_token: 'r'.repeat(900) } });
  store.write(secret);
  assert.ok(keychain.items.size >= 3, 'split into items short enough for one security -i line');
  assert.equal(store.read(), secret);
  assert.ok(keychain.argv.flat().every(arg => !arg.includes('aaaa') && !arg.includes('rrrr')), 'no part of it in argv');
  store.write('short');
  assert.equal(store.read(), 'short');
  assert.equal(keychain.items.size, 1, 'a shorter secret leaves no stale chunk behind');
  store.remove();
  assert.equal(store.read(), null);
  assert.equal(keychain.items.size, 0);
});

test('a damaged or unanswered Keychain is an error, and memory stores keep nothing on disk', () => {
  const keychain = fakeKeychain();
  keychain.items.set('plaud.0', 'not-a-count');
  assert.throws(() => keychainSecretStore('plaud', keychain.run).read(), /could not be read/);
  assert.throws(() => keychainSecretStore('plaud', () => ({ status: 1, stdout: '' })).read(), /did not answer/);
  assert.throws(() => keychainSecretStore('bad name', keychain.run), /cannot name/);
  const memory = memorySecretStore();
  memory.write('x');
  assert.equal(memory.read(), 'x');
  memory.remove();
  assert.equal(memory.read(), null);
});
