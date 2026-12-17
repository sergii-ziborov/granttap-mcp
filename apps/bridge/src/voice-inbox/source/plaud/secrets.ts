import { spawnSync } from 'node:child_process';

/**
 * Where the PLAUD sign-in lives: the macOS login Keychain, or only memory. Tokens never reach a file,
 * a log, a process argument or the relay. `security -i` reads one command per line of about 4 KB, so
 * a long secret is base64 split over numbered items; the first one also says how many there are.
 */
export type SecretStore = { read(): string | null; write(value: string): void; remove(): void };

export function memorySecretStore(): SecretStore {
  let value: string | null = null;
  return { read: () => value, write: next => { value = next; }, remove: () => { value = null; } };
}

type Runner = (args: string[], input?: string) => { status: number | null; stdout: string };
const security: Runner = (args, input) => {
  const result = spawnSync('security', args, { encoding: 'utf8', timeout: 10_000, ...(input === undefined ? {} : { input }) });
  return { status: result.status, stdout: result.stdout ?? '' };
};
const SERVICE = 'GrantTap PLAUD';
const CHUNK = 3_000;
const MAX_CHUNKS = 32;

export function keychainSecretStore(account: string, run: Runner = security): SecretStore {
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(account)) throw new Error('the account name cannot name a Keychain item');
  const item = (index: number) => `${account}.${index}`;
  const find = (index: number): string | null => {
    const found = run(['find-generic-password', '-a', item(index), '-s', SERVICE, '-w']);
    if (found.status === 44) return null;
    if (found.status !== 0) throw new Error('the Keychain did not answer');
    return found.stdout.trim();
  };
  const drop = (from: number) => {
    for (let index = from; index < MAX_CHUNKS; index += 1) {
      if (run(['delete-generic-password', '-a', item(index), '-s', SERVICE]).status !== 0) break;
    }
  };
  return {
    read() {
      const first = find(0);
      if (first === null) return null;
      const [, count, head] = /^(\d{1,2}):(\S*)$/.exec(first) ?? [];
      if (!count || Number(count) < 1 || Number(count) > MAX_CHUNKS) throw new Error('the PLAUD sign-in could not be read');
      const parts = [head!];
      for (let index = 1; index < Number(count); index += 1) {
        const part = find(index);
        if (part === null) throw new Error('the PLAUD sign-in could not be read');
        parts.push(part);
      }
      return Buffer.from(parts.join(''), 'base64').toString('utf8');
    },
    write(value) {
      const encoded = Buffer.from(value, 'utf8').toString('base64');
      const parts = encoded.match(new RegExp(`.{1,${CHUNK}}`, 'g')) ?? [''];
      if (parts.length > MAX_CHUNKS) throw new Error('the PLAUD sign-in is too large for the Keychain');
      const lines = parts.map((part, index) =>
        `add-generic-password -U -a ${item(index)} -s "${SERVICE}" -w ${index === 0 ? `${parts.length}:${part}` : part}`);
      if (run(['-i'], `${lines.join('\n')}\n`).status !== 0) throw new Error('the Keychain did not keep the PLAUD sign-in');
      drop(parts.length);
    },
    remove() { drop(0); },
  };
}
