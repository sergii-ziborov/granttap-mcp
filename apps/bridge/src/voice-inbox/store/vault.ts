import { spawnSync } from 'node:child_process';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, basename } from 'node:path';
import { generateTransferKey, openWithTransferKey, sealWithTransferKey } from '../../../../../packages/core/crypto';
import { withStoreLock } from '../../../../../packages/core/store-file-lock';
import { emptyState, VoiceInboxState } from './records';

/**
 * The importer's Voice Inbox state on disk: one file sealed with a 256-bit key that is kept apart from it
 * (the Keychain on a Mac; only memory in session mode), replaced whole with fsync under the store lock.
 * A file that cannot be opened is never overwritten: sends stop and the history stays for a person to see.
 */
export type KeyStore = { persistent: boolean; read(): string | null; create(): string };
export type VaultErrorCode = 'unreadable' | 'newer' | 'key_missing' | 'key_store';
export class VaultError extends Error {
  constructor(readonly code: VaultErrorCode, message: string) { super(message); }
}

export type Vault = {
  read(): VoiceInboxState;
  /** Reads, changes and saves in one step; saved only when `change` says it changed something. */
  update<T>(change: (state: VoiceInboxState) => { changed: boolean; value: T }): T;
};

export function memoryKeyStore(): KeyStore {
  let key: string | null = null;
  return { persistent: false, read: () => key, create: () => (key = generateTransferKey()) };
}

type Runner = (args: string[], input?: string) => { status: number | null; stdout: string };
const security: Runner = (args, input) => {
  const result = spawnSync('security', args, { encoding: 'utf8', timeout: 10_000, ...(input === undefined ? {} : { input }) });
  return { status: result.status, stdout: result.stdout ?? '' };
};
const SERVICE = 'GrantTap Voice Inbox';

/** The macOS login Keychain. The key goes to `security` on stdin, never in its arguments. */
export function keychainKeyStore(account: string, run: Runner = security): KeyStore {
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(account)) throw new VaultError('key_store', 'the account name cannot name a Keychain item');
  return {
    persistent: true,
    read() {
      const found = run(['find-generic-password', '-a', account, '-s', SERVICE, '-w']);
      if (found.status === 44) return null;
      if (found.status !== 0) throw new VaultError('key_store', 'the Keychain did not answer');
      return found.stdout.trim() || null;
    },
    create() {
      const key = generateTransferKey();
      const saved = run(['-i'], `add-generic-password -U -a ${account} -s "${SERVICE}" -w ${key}\n`);
      if (saved.status !== 0) throw new VaultError('key_store', 'the Keychain did not keep the key');
      return key;
    },
  };
}

function syncDirectory(path: string): void {
  let fd: number | undefined;
  try { fd = openSync(path, 'r'); fsyncSync(fd); }
  catch (error) { if (!['EINVAL', 'ENOTSUP', 'EPERM', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function writeAtomically(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    const fd = openSync(temporary, 'wx', 0o600);
    try { writeFileSync(fd, contents); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, path);
    syncDirectory(dirname(path));
  } finally {
    try { unlinkSync(temporary); } catch { /* Already renamed into place. */ }
  }
}

function load(path: string, keys: KeyStore): VoiceInboxState {
  let raw: string;
  try { raw = readFileSync(path, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyState();
    throw new VaultError('unreadable', `the Voice Inbox state could not be read (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  let file: { version?: unknown; nonce?: unknown; box?: unknown };
  try { file = JSON.parse(raw) as typeof file; } catch { throw new VaultError('unreadable', 'the Voice Inbox state is damaged'); }
  if (typeof file.version === 'number' && file.version > 1) throw new VaultError('newer', 'a newer GrantTap wrote this Voice Inbox state');
  if (file.version !== 1 || typeof file.nonce !== 'string' || typeof file.box !== 'string') {
    throw new VaultError('unreadable', 'the Voice Inbox state is damaged');
  }
  const key = keys.read();
  if (key === null) throw new VaultError('key_missing', 'the key of the Voice Inbox state is missing');
  const parsed = VoiceInboxState.safeParse(openWithTransferKey(file.nonce, file.box, key));
  if (!parsed.success) throw new VaultError('unreadable', 'the Voice Inbox state cannot be opened with this key');
  return parsed.data;
}

export function openVault(path: string, keys: KeyStore): Vault {
  return {
    read: () => load(path, keys),
    update(change) {
      return withStoreLock(path, () => {
        const state = load(path, keys), result = change(state);
        if (result.changed) {
          const key = keys.read() ?? keys.create();
          writeAtomically(path, JSON.stringify({ version: 1, ...sealWithTransferKey(VoiceInboxState.parse(state), key) }));
        }
        return result.value;
      });
    },
  };
}
