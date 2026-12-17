#!/usr/bin/env node
/**
 * Voice Inbox stage 0: what the PLAUD MCP server really offers, before any importer is written.
 *
 * The owner signs in to PLAUD in the browser (OAuth with PKCE, redirected to a loopback port on this
 * computer). The probe then lists the server's tools and writes, to `--out`:
 *   tools.json   the public tool catalog (names, descriptions, input schemas),
 *   matrix.md    which tools look like they cover what Voice Inbox needs,
 *   shapes/*.json with `--sample`: each read-only tool's answer for the newest recording, as shape only.
 * Tokens stay in this process's memory and are never printed or written; nothing about a recording is
 * written but field names and kinds. Audio is never requested and nothing in the account is changed.
 *
 *   node --import tsx scripts/diagnostics/plaud-probe.ts --out <empty folder> [--sample] [--url <server>]
 *
 * The default server is the one PLAUD documents at https://docs.plaud.ai/documentation/personal_access/mcp.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { capabilityMatrix, readOnlyTool, shapeOf, type ToolSummary } from '../../apps/bridge/src/voice-inbox/source/plaud/shape';

const args = process.argv.slice(2);
const option = (name: string) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const out = option('--out');
const server = new URL(option('--url') ?? 'https://mcp.plaud.ai/mcp');
if (!out) { process.stderr.write('Usage: plaud-probe.ts --out <empty folder> [--sample] [--url <server>]\n'); process.exit(2); }
mkdirSync(resolve(out), { recursive: true });
if (readdirSync(resolve(out)).length > 0) { process.stderr.write('The --out folder must be empty.\n'); process.exit(2); }

/** Waits for the browser to come back to the loopback port with a code for the state this run made. */
function loopback(state: string): Promise<{ redirect: string; code: Promise<string>; close: () => void }> {
  return new Promise(started => {
    let settle: (code: string) => void, fail: (error: Error) => void;
    const code = new Promise<string>((ok, no) => { settle = ok; fail = no; });
    const http: Server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/callback') { response.writeHead(404).end(); return; }
      const ok = url.searchParams.get('state') === state && url.searchParams.get('code');
      response.writeHead(ok ? 200 : 400, { 'content-type': 'text/plain; charset=utf-8' })
        .end(ok ? 'GrantTap: PLAUD sign-in received. You can close this tab.' : 'GrantTap: this sign-in was not for this probe.');
      if (ok) settle(url.searchParams.get('code')!);
      else fail(new Error(`PLAUD sign-in did not complete: ${url.searchParams.get('error') ?? 'wrong state'}`));
    });
    http.listen(0, '127.0.0.1', () => {
      const port = (http.address() as { port: number }).port;
      started({ redirect: `http://127.0.0.1:${port}/callback`, code, close: () => http.close() });
    });
  });
}

function provider(redirect: string, state: string): OAuthClientProvider {
  let client: OAuthClientInformationMixed | undefined, tokens: OAuthTokens | undefined, verifier = '';
  return {
    get redirectUrl() { return redirect; },
    get clientMetadata() {
      return { client_name: 'GrantTap Voice Inbox (probe)', redirect_uris: [redirect], token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] };
    },
    state: () => state,
    clientInformation: () => client,
    saveClientInformation: info => { client = info; },
    tokens: () => tokens,
    saveTokens: next => { tokens = next; },
    saveCodeVerifier: next => { verifier = next; },
    codeVerifier: () => verifier,
    redirectToAuthorization: url => {
      process.stderr.write(`Sign in to PLAUD in the browser. If it did not open, visit:\n${url.href}\n`);
      if (process.platform === 'darwin') spawn('open', [url.href], { stdio: 'ignore', detached: true }).unref();
    },
  };
}

async function connect(): Promise<Client> {
  const state = randomBytes(16).toString('hex');
  const callback = await loopback(state);
  const auth = provider(callback.redirect, state);
  const client = new Client({ name: 'granttap-voice-inbox-probe', version: '0' });
  // The first transport keeps the resource metadata and scope the server named in its 401; finish there.
  const first = new StreamableHTTPClientTransport(server, { authProvider: auth });
  try {
    await client.connect(first);
    return client;
  } catch (error) {
    if (!(error instanceof UnauthorizedError)) throw error;
  }
  const code = await Promise.race([callback.code, new Promise<never>((_ok, no) =>
    setTimeout(() => no(new Error('PLAUD sign-in timed out after 10 minutes.')), 600_000).unref())]);
  callback.close();
  await first.finishAuth(code);
  const ready = new Client({ name: 'granttap-voice-inbox-probe', version: '0' });
  await ready.connect(new StreamableHTTPClientTransport(server, { authProvider: auth }));
  return ready;
}

async function tools(client: Client): Promise<ToolSummary[]> {
  const all: ToolSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined);
    all.push(...page.tools.map(tool => ({ name: tool.name, description: tool.description,
      inputSchema: tool.inputSchema as ToolSummary['inputSchema'], annotations: tool.annotations })));
    cursor = page.nextCursor;
  } while (cursor && all.length < 500);
  return all;
}

/** The newest recording's id, kept in memory only, from a list tool's answer. */
function firstId(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || typeof value !== 'object') {
    if (typeof value === 'string' && /^[[{]/.test(value)) { try { return firstId(JSON.parse(value), depth + 1); } catch { return null; } }
    return null;
  }
  for (const [key, inner] of Object.entries(value)) {
    if (/^(file_?id|recording_?id|id)$/i.test(key) && typeof inner === 'string' && inner.length > 0) return inner;
    const found = firstId(inner, depth + 1);
    if (found) return found;
  }
  return null;
}

async function sample(client: Client, catalog: ToolSummary[]): Promise<void> {
  mkdirSync(join(resolve(out!), 'shapes'));
  const call = async (name: string, input: Record<string, unknown>) => {
    try {
      const result = await client.callTool({ name, arguments: input }, undefined, { timeout: 30_000 });
      writeFileSync(join(resolve(out!), 'shapes', `${name}.json`), `${JSON.stringify(shapeOf(result), null, 2)}\n`, { mode: 0o600 });
      return result;
    } catch (error) {
      process.stderr.write(`${name}: ${(error as Error).name}\n`);
      return null;
    }
  };
  const required = (tool: ToolSummary) => ((tool.inputSchema as { required?: string[] } | undefined)?.required ?? []);
  const readable = catalog.filter(tool => readOnlyTool(tool.name, tool.description));
  let id: string | null = null;
  for (const tool of readable.filter(item => required(item).length === 0)) {
    const result = await call(tool.name, {});
    if (!id && /^(list|search)/i.test(tool.name)) id = firstId(result);
  }
  if (!id) return;
  for (const tool of readable) {
    const needs = required(tool);
    if (needs.length === 1 && /(^|_)(file_?id|recording_?id|id)$/i.test(needs[0]!)) await call(tool.name, { [needs[0]!]: id });
  }
}

const client = await connect();
const catalog = await tools(client);
const version = client.getServerVersion();
writeFileSync(join(resolve(out), 'tools.json'), `${JSON.stringify({ server: server.origin, version: version?.version,
  capabilities: Object.keys(client.getServerCapabilities() ?? {}), tools: catalog }, null, 2)}\n`, { mode: 0o600 });
const matrix = capabilityMatrix(catalog);
writeFileSync(join(resolve(out), 'matrix.md'), ['| Need | Tools |', '| --- | --- |',
  ...matrix.map(row => `| ${row.need} | ${row.tools.join(', ') || '— not offered'} |`), ''].join('\n'), { mode: 0o600 });
if (args.includes('--sample')) await sample(client, catalog);
await client.close();
process.stdout.write(`${catalog.length} tools listed; ${matrix.filter(row => row.tools.length === 0).length} needs not covered. `
  + `Wrote ${resolve(out)}.\n`);
