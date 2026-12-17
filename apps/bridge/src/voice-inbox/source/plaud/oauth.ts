import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { SourceError } from '../types';
import type { SecretStore } from './secrets';

/**
 * Signing in to PLAUD: OAuth with PKCE and dynamic client registration, the browser coming back to a
 * loopback port on this computer (what the live server accepted). Only a person's explicit Connect
 * opens a browser; a background pass that needs a new sign-in reports `auth`, so the owner reconnects.
 */
export const PLAUD_SERVER = new URL('https://mcp.plaud.ai/mcp');
type Stored = { redirect?: string; client?: OAuthClientInformationMixed; tokens?: OAuthTokens };
export type Interactive = { redirect: string; state: string; open: (url: URL) => void };
export type SignInProvider = OAuthClientProvider & { readonly signInNeeded: boolean };

function load(secrets: SecretStore): Stored {
  try { return JSON.parse(secrets.read() ?? '{}') as Stored; } catch { return {}; }
}

export function signInProvider(secrets: SecretStore, interactive: Interactive | null): SignInProvider {
  let verifier = '', signInNeeded = false;
  const save = (change: (stored: Stored) => Stored) => secrets.write(JSON.stringify(change(load(secrets))));
  const redirect = () => interactive?.redirect ?? load(secrets).redirect;
  return {
    get signInNeeded() { return signInNeeded; },
    get redirectUrl() { return redirect(); },
    get clientMetadata() {
      return { client_name: 'GrantTap Voice Inbox', redirect_uris: [redirect() ?? 'http://127.0.0.1/callback'],
        token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] };
    },
    ...(interactive ? { state: () => interactive.state } : {}),
    clientInformation() {
      const stored = load(secrets);
      return stored.redirect === redirect() ? stored.client : undefined;
    },
    saveClientInformation(client) { save(() => ({ redirect: redirect(), client })); },
    tokens: () => load(secrets).tokens,
    saveTokens(tokens) { save(stored => ({ ...stored, tokens })); },
    saveCodeVerifier(next) { verifier = next; },
    codeVerifier: () => verifier,
    redirectToAuthorization(url) {
      if (interactive) return interactive.open(url);
      signInNeeded = true;
      throw new SourceError('auth');
    },
    invalidateCredentials(scope) {
      if (scope === 'all') return secrets.remove();
      if (scope === 'verifier') { verifier = ''; return; }
      save(stored => { const next = { ...stored }; delete next[scope === 'client' ? 'client' : 'tokens']; return next; });
    },
  };
}

/** Waits on 127.0.0.1 for the browser to come back with a code for this sign-in's state. */
export function loopback(state: string): Promise<{ redirect: string; code: Promise<string>; close: () => void }> {
  return new Promise(started => {
    let settle!: (code: string) => void, fail!: (error: Error) => void;
    const code = new Promise<string>((ok, no) => { settle = ok; fail = no; });
    code.catch(() => {});
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/callback') { response.writeHead(404).end(); return; }
      const received = url.searchParams.get('state') === state ? url.searchParams.get('code') : null;
      response.writeHead(received ? 200 : 400, { 'content-type': 'text/plain; charset=utf-8' })
        .end(received ? 'GrantTap: PLAUD is connected. You can close this tab.' : 'GrantTap: this sign-in was not for this computer.');
      if (received) settle(received);
      else fail(new Error('the PLAUD sign-in did not complete'));
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      started({ redirect: `http://127.0.0.1:${port}/callback`, code, close: () => server.close() });
    });
  });
}

/** The owner's Connect: opens the browser, waits for the sign-in and keeps it in `secrets`. */
export async function signIn(secrets: SecretStore, open: (url: URL) => void, options: { server?: URL; timeoutMs?: number } = {})
  : Promise<void> {
  const state = randomBytes(16).toString('hex');
  const callback = await loopback(state);
  try {
    const transport = new StreamableHTTPClientTransport(options.server ?? PLAUD_SERVER,
      { authProvider: signInProvider(secrets, { redirect: callback.redirect, state, open }) });
    const client = new Client({ name: 'granttap-voice-inbox', version: '1' });
    try {
      await client.connect(transport);
      await client.close();
      return;
    } catch (error) {
      if (!(error instanceof UnauthorizedError)) throw error;
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_ok, no) => { timer = setTimeout(() => no(new Error('the PLAUD sign-in timed out')), options.timeoutMs ?? 600_000); });
    try { await transport.finishAuth(await Promise.race([callback.code, late])); } finally { clearTimeout(timer); }
  } finally { callback.close(); }
}
