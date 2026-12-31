import { join } from 'node:path';
import { configDir } from '../../config/runtime/paths';
import { PreparedTaskTransfers } from '../index';

let current: { root: string; store: PreparedTaskTransfers } | undefined;
export function localTaskTransfers(): PreparedTaskTransfers {
  const root = join(configDir(), 'task-transfers');
  if (current?.root !== root) current = { root,
    store: new PreparedTaskTransfers(root, join(configDir(), 'workspaces', 'task-context')) };
  return current.store;
}

/**
 * The chat the person sees for a provider's own session id. A moved Task keeps one chat id while the agent
 * runs under an id of its own, and that is the only id its hooks and MCP calls name. A question, a rule or
 * the approval mode of the chat is kept under the chat's id.
 */
export function chatIdOf(provider: string | undefined, sessionId: string): string;
export function chatIdOf(provider: string | undefined, sessionId: string | undefined): string | undefined;
export function chatIdOf(provider: string | undefined, sessionId: string | undefined): string | undefined {
  if (!sessionId || sessionId.startsWith('transfer-')) return sessionId;
  try { return localTaskTransfers().executionForNative(provider, sessionId)?.sessionId ?? sessionId; }
  catch { return sessionId; }
}
