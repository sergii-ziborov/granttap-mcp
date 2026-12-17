import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { SourceError } from '../types';
import { PlaudToolError, type ToolCall } from './importer';
import { PLAUD_SERVER, signInProvider, type SignInProvider } from './oauth';
import type { SecretStore } from './secrets';

/**
 * The background connection to PLAUD's MCP server under the stored sign-in. Only the tools Voice Inbox
 * reads are called; a failed transport is dropped so the next call connects again, and every failure
 * leaves as a `SourceError` kind, never with the server's text.
 */
type ToolAnswer = { isError?: boolean; structuredContent?: unknown; content?: unknown };
export type McpLike = {
  callTool(params: { name: string; arguments: Record<string, unknown> }, schema?: undefined,
    options?: { signal?: AbortSignal; timeout?: number }): Promise<ToolAnswer>;
  close(): Promise<void>;
};
export type ToolConnection = { call: ToolCall; close(): Promise<void> };

const READ_TOOLS = new Set(['get_current_user', 'list_files', 'get_note', 'get_transcript']);
const NETWORK = /^(ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|ENETUNREACH|EHOSTUNREACH|UND_ERR)/;

export function sourceErrorOf(error: unknown, signInNeeded: boolean): SourceError {
  if (error instanceof SourceError) return error;
  if (signInNeeded || error instanceof UnauthorizedError) return new SourceError('auth');
  if (error instanceof StreamableHTTPError) {
    const status = error.code ?? 0;
    return new SourceError(status === 401 ? 'auth' : status === 403 ? 'forbidden' : status === 429 ? 'rate_limited'
      : status === 408 ? 'network' : 'server');
  }
  if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) return new SourceError('network');
  const code = (error as { cause?: { code?: unknown } }).cause?.code ?? (error as { code?: unknown }).code;
  if ((typeof code === 'string' && NETWORK.test(code)) || (error as Error).name === 'AbortError') return new SourceError('network');
  return new SourceError('server');
}

function answerOf(answer: ToolAnswer): unknown {
  if (answer.isError) throw new PlaudToolError();
  if (answer.structuredContent !== undefined) return answer.structuredContent;
  const first = Array.isArray(answer.content) ? (answer.content[0] as { text?: unknown } | undefined) : undefined;
  try { return typeof first?.text === 'string' ? JSON.parse(first.text) : undefined; } catch { return undefined; }
}

async function connectClient(provider: SignInProvider, server: URL): Promise<McpLike> {
  const client = new Client({ name: 'granttap-voice-inbox', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(server, { authProvider: provider }));
  return client as unknown as McpLike;
}

export function plaudToolCall(secrets: SecretStore, options: { server?: URL;
  connect?: (provider: SignInProvider) => Promise<McpLike> } = {}): ToolConnection {
  const provider = signInProvider(secrets, null);
  const connect = options.connect ?? (next => connectClient(next, options.server ?? PLAUD_SERVER));
  let client: Promise<McpLike> | null = null;
  const drop = async () => {
    const closing = client;
    client = null;
    await closing?.then(open => open.close()).catch(() => {});
  };
  return {
    async call(name, args, signal) {
      if (!READ_TOOLS.has(name)) throw new Error(`the PLAUD tool ${name} is not called by Voice Inbox`);
      try {
        client ??= connect(provider);
        return answerOf(await (await client).callTool({ name, arguments: args }, undefined, { signal, timeout: 60_000 }));
      } catch (error) {
        if (error instanceof PlaudToolError) throw error;
        await drop();
        throw sourceErrorOf(error, provider.signInNeeded);
      }
    },
    close: drop,
  };
}
