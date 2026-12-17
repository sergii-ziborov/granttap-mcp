import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import type { SignInRequest, SignInResult } from '../../../../../packages/protocol/schema';
import { connectSource, type ConnectOutcome } from '../cli/plaud';
import { plaudToolCall } from '../source/plaud/connection';
import { signIn } from '../source/plaud/oauth';
import type { Inbox } from './runtime';

/** How long a person has to finish the PLAUD page on their device. */
export const CONNECT_PATIENCE_MS = 600_000;
type Waiting = { port: number; peer: string; expiresAt: number };
const waiting = new Map<string, Waiting>();

/** After the sign-in: which PLAUD account this is, kept only as a hash, and the inbox made to read it. */
export async function finishConnect(inbox: Inbox, now: number, signal = new AbortController().signal): Promise<ConnectOutcome> {
  const tools = plaudToolCall(inbox.secrets);
  const user = await tools.call('get_current_user', {}, signal).finally(() => tools.close()) as { id?: unknown } | undefined;
  if (typeof user?.id !== 'string') throw new Error('PLAUD did not say which account this is');
  const accountHash = createHash('sha256').update(`plaud:${user.id}`).digest('hex');
  const outcome = inbox.vault.update(state => {
    const result = connectSource(state, { accountHash, now, epoch: randomBytes(8).toString('hex') });
    return { changed: result !== 'other_account', value: result };
  });
  if (outcome === 'other_account') inbox.secrets.remove();
  return outcome;
}

/**
 * Connect started on the owner's device: the PLAUD page opens there, as a `signin.request` to that device
 * only, and the browser's redirect comes back as a `signin.result` that is replayed to the loopback port
 * waiting here. The code is useless without the verifier this computer keeps; tokens never leave it.
 */
export async function connectFromDevice(inbox: Inbox, peer: string, send: (request: SignInRequest) => Promise<void>,
  clock: () => number = Date.now): Promise<ConnectOutcome> {
  await signIn(inbox.secrets, deviceOpener(peer, send, clock), { timeoutMs: CONNECT_PATIENCE_MS });
  return finishConnect(inbox, clock());
}

/** Opens the PLAUD page on the device: one `signin.request` naming the loopback port this sign-in waits on. */
export function deviceOpener(peer: string, send: (request: SignInRequest) => Promise<void>, clock: () => number = Date.now)
  : (url: URL) => void {
  return url => {
    const port = Number(new URL(url.searchParams.get('redirect_uri') ?? 'http://127.0.0.1').port);
    const id = randomBytes(12).toString('base64url'), now = clock();
    for (const [key, entry] of waiting) if (entry.peer === peer || entry.expiresAt < now) waiting.delete(key);
    waiting.set(id, { port, peer, expiresAt: now + CONNECT_PATIENCE_MS });
    void send({ type: 'signin.request', id, url: url.href, service: 'PLAUD', reason: 'Connect PLAUD to GrantTap Voice Inbox',
      callbackPort: port, createdAt: now, expiresAt: now + CONNECT_PATIENCE_MS }).catch(() => {});
  };
}

function replay(port: number, target: string): Promise<void> {
  return new Promise(done => {
    const call = request({ host: '127.0.0.1', port, path: target, method: 'GET', timeout: 10_000 }, response => {
      response.resume();
      response.on('end', () => done());
    });
    call.on('error', () => done());
    call.on('timeout', () => { call.destroy(); done(); });
    call.end();
  });
}

/**
 * The device's answer to a PLAUD page it opened. `false`: not a sign-in this computer waits for from that
 * device. A cancelled page ends the wait at once instead of after ten minutes.
 */
export async function receiveSignIn(result: SignInResult, peer: string, clock: () => number = Date.now): Promise<boolean> {
  const entry = waiting.get(result.id);
  if (!entry || entry.peer !== peer || entry.expiresAt < clock()) return false;
  waiting.delete(result.id);
  const callback = result.outcome === 'completed' ? result.callback : undefined;
  const target = callback?.path === '/callback' ? `${callback.path}${callback.query ? `?${callback.query}` : ''}` : '/callback?state=cancelled';
  await replay(entry.port, target);
  return true;
}
