import { z } from 'zod';

/**
 * An extra Claude Code sign-in on one computer, kept in its own config folder (`~/.claude-<id>`) and
 * chosen from the phone. The computer's default Claude Code config is not one of them.
 */
export const MAX_AGENT_ACCOUNTS = 8;
export const AgentAccountId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
export type AgentAccountId = z.infer<typeof AgentAccountId>;
/** Free text chosen on the phone ("Work", "Home", "Работа"): trimmed, 1–40 characters, no control characters. */
export const AgentAccountLabel = z.string().trim().min(1).max(40)
  .refine(value => !/\p{Cc}/u.test(value), 'An account name has no control characters');
/** The agents an account can be added for; v1 has Claude Code only. */
export const AgentAccountAgent = z.literal('claude');
export const AgentAccountAuthentication = z.enum(['signed-in', 'signed-out', 'unknown']);
export type AgentAccountAuthentication = z.infer<typeof AgentAccountAuthentication>;

/** One account as `sessions.status` lists it (`agentAccounts`), for New Task. */
export const AgentAccountSummary = z.object({
  id: AgentAccountId, agent: AgentAccountAgent, label: AgentAccountLabel,
  authentication: AgentAccountAuthentication,
});
export type AgentAccountSummary = z.infer<typeof AgentAccountSummary>;

/** One account as the computer's management snapshot lists it (`accounts`). */
export const AgentAccountState = AgentAccountSummary.extend({
  activeRequests: z.number().int().nonnegative(),
  createdAt: z.number().finite(),
});
export type AgentAccountState = z.infer<typeof AgentAccountState>;
