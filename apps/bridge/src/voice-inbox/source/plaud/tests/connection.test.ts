import assert from 'node:assert/strict';
import test from 'node:test';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { SourceError } from '../../types';
import { plaudToolCall, sourceErrorOf } from '../connection';
import { PlaudToolError } from '../importer';
import { loopback, signInProvider } from '../oauth';
import { memorySecretStore } from '../secrets';

const signal = new AbortController().signal;
const kind = (error: unknown) => sourceErrorOf(error, false).kind;

test('failures map to what the source should do next, by kind only', () => {
  assert.equal(kind(new UnauthorizedError('x')), 'auth');
  assert.equal(kind(new StreamableHTTPError(401, 'x')), 'auth');
  assert.equal(kind(new StreamableHTTPError(403, 'x')), 'forbidden');
  assert.equal(kind(new StreamableHTTPError(429, 'x')), 'rate_limited');
  assert.equal(kind(new StreamableHTTPError(503, 'x')), 'server');
  assert.equal(kind(new McpError(ErrorCode.RequestTimeout, 'x')), 'network');
  assert.equal(kind(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })), 'network');
  assert.equal(kind(new Error('anything else')), 'server');
  assert.equal(sourceErrorOf(new Error('wrapped'), true).kind, 'auth', 'a background sign-in request means reconnect');
  assert.equal(sourceErrorOf(new SourceError('forbidden'), false).kind, 'forbidden');
});

test('tool calls return structured answers, reconnect after a transport failure and never ask for audio', async () => {
  let connects = 0, fail = false;
  const answers: Record<string, { isError?: boolean; structuredContent?: unknown; content?: unknown }> = { list_files: { structuredContent: { data: [] } }, get_note: { isError: true, content: [] },
    get_transcript: { content: [{ type: 'text', text: '{"segments":[]}' }] } };
  const tools = plaudToolCall(memorySecretStore(), { connect: async () => {
    connects += 1;
    return { callTool: async (params: { name: string }) => {
      if (fail) { fail = false; throw new StreamableHTTPError(502, 'x'); }
      return answers[params.name]!;
    }, close: async () => {} };
  } });
  assert.deepEqual(await tools.call('list_files', {}, signal), { data: [] });
  assert.deepEqual(await tools.call('get_transcript', {}, signal), { segments: [] });
  await assert.rejects(tools.call('get_note', {}, signal), PlaudToolError);
  fail = true;
  await assert.rejects(tools.call('list_files', {}, signal), (error: unknown) => error instanceof SourceError && error.kind === 'server');
  assert.deepEqual(await tools.call('list_files', {}, signal), { data: [] });
  assert.equal(connects, 2, 'a failed transport is dropped and the next call connects again');
  await assert.rejects(tools.call('get_file', { file_id: 'x' }, signal), /not called/);
  await tools.close();
});

test('the sign-in lives in the secret store, and the background never opens a browser', async () => {
  const secrets = memorySecretStore();
  const opened: string[] = [];
  const interactive = signInProvider(secrets, { redirect: 'http://127.0.0.1:5000/callback', state: 's1', open: url => opened.push(url.href) });
  assert.equal(await interactive.clientInformation(), undefined);
  await interactive.saveClientInformation!({ client_id: 'client-1' });
  await interactive.saveTokens({ access_token: 'secret-access', token_type: 'Bearer', refresh_token: 'secret-refresh' });
  await interactive.redirectToAuthorization(new URL('https://plaud.example/authorize'));
  assert.deepEqual(opened, ['https://plaud.example/authorize']);
  const background = signInProvider(secrets, null);
  assert.equal(background.redirectUrl, 'http://127.0.0.1:5000/callback');
  assert.deepEqual(await background.clientInformation(), { client_id: 'client-1' });
  assert.equal((await background.tokens())?.refresh_token, 'secret-refresh');
  assert.throws(() => background.redirectToAuthorization(new URL('https://plaud.example/authorize')),
    (error: unknown) => error instanceof SourceError && error.kind === 'auth');
  const elsewhere = signInProvider(secrets, { redirect: 'http://127.0.0.1:6000/callback', state: 's2', open: () => {} });
  assert.equal(await elsewhere.clientInformation(), undefined, 'a new loopback port registers again');
  await background.invalidateCredentials!('tokens');
  assert.equal(await background.tokens(), undefined);
  await background.invalidateCredentials!('all');
  assert.equal(secrets.read(), null);
});

test('the loopback port accepts only the browser coming back for this sign-in', async () => {
  const callback = await loopback('state-1');
  try {
    assert.match(callback.redirect, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    assert.equal((await fetch(callback.redirect.replace('/callback', '/other'))).status, 404);
    assert.equal((await fetch(`${callback.redirect}?state=state-1&code=abc`)).status, 200);
    assert.equal(await callback.code, 'abc');
  } finally { callback.close(); }
  const refused = await loopback('state-2');
  try {
    const failed = assert.rejects(refused.code, /did not complete/);
    assert.equal((await fetch(`${refused.redirect}?state=other&code=abc`)).status, 400);
    await failed;
  } finally { refused.close(); }
});
