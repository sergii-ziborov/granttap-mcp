/** What a phone turn runs a Claude chat with, and whether the chat's running process can take that turn now. */
import type { SessionInfo } from '../../../../../packages/protocol/schema';
import { loadRuntimeConfig } from '../../config';
import type { DeliveryOptions } from '../payload/types';
import { claudeTurnPermissionMode, resumedEffort } from '../process/provider-effort';
import { openRunFor, type OpenClaudeRun, type RunSettings } from '.';

type Chosen = Pick<DeliveryOptions, 'model' | 'permissionMode' | 'effort'>;

export function claudeRunSettings(session: SessionInfo, chosen: Chosen): RunSettings {
  const disabled = loadRuntimeConfig().sessionMcpDisabled[session.sessionId] ?? [];
  return { model: chosen.model, permissionMode: claudeTurnPermissionMode(chosen.permissionMode, session),
    effort: resumedEffort('claude', session, chosen), disabledMcp: disabled.map(name => `mcp__${name}`).join(',') || undefined };
}

/**
 * The chat's own process, when its turn has ended and only background work keeps it going; with `midTurn`, for a
 * message the person sent with Send now, also while a turn is going on.
 */
export function openRunOf(session: SessionInfo | undefined, chosen: Chosen, midTurn = false): OpenClaudeRun | undefined {
  return session?.agent === 'claude' ? openRunFor(session.sessionId, claudeRunSettings(session, chosen), midTurn) : undefined;
}
