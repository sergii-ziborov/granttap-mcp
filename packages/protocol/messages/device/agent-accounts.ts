import { z } from 'zod';

/**
 * An extra agent sign-in on one computer, kept in its own folder and chosen from the phone: a Claude Code account
 * (`~/.claude-<id>`), or, in a pod only, a Kimi Code (`~/.kimi-code-<id>`) or Google Antigravity
 * (`~/.gemini-<id>`) one. The computer's default sign-in of each agent is not one of them.
 */
export const MAX_AGENT_ACCOUNTS = 8;
export const AgentAccountId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
export type AgentAccountId = z.infer<typeof AgentAccountId>;
/** Free text chosen on the phone ("Work", "Home", "Работа"): trimmed, 1–40 characters, no control characters. */
export const AgentAccountLabel = z.string().trim().min(1).max(40)
  .refine(value => !/\p{Cc}/u.test(value), 'An account name has no control characters');
/**
 * The agents an account can be added for. Claude Code since 0.8.240; Kimi Code and Google Antigravity
 * (granttap-mcp 0.8.256+) only as a pod, the computer refuses one without `accountPod`.
 */
export const AgentAccountAgent = z.enum(['claude', 'kimi', 'antigravity']);
export type AgentAccountAgent = z.infer<typeof AgentAccountAgent>;
export const AgentAccountAuthentication = z.enum(['signed-in', 'signed-out', 'unknown']);
export type AgentAccountAuthentication = z.infer<typeof AgentAccountAuthentication>;

/**
 * A pod: the account's agent runs in a Podman or Docker container on the same computer, which sees only the
 * account's folder and `folders` (`apps/bridge/src/agent-pods`). Mac and Linux. The snapshot's `podAgents`
 * names those this computer has a pod recipe for; `grok` and `codex` are reserved and not offered yet.
 */
export const AgentPodProvider = z.enum(['antigravity', 'grok', 'codex', 'claude', 'kimi']);
export const AgentPodEngine = z.enum(['podman', 'docker']);
export type AgentPodEngine = z.infer<typeof AgentPodEngine>;
export const MAX_POD_FOLDERS = 8;
export const AgentPodFolder = z.string().min(2).max(1_024)
  .refine(value => value.startsWith('/') && !/\p{Cc}/u.test(value) && !value.split('/').includes('..'),
    'A pod folder is an absolute path');
/** `account-add` with a pod: the project folders it sees, and the engine when the person chose one. */
export const AgentPodRequest = z.object({
  folders: z.array(AgentPodFolder).min(1).max(MAX_POD_FOLDERS),
  engine: AgentPodEngine.optional(),
}).strict();
export type AgentPodRequest = z.infer<typeof AgentPodRequest>;
export const AgentPodPhase = z.enum(['preparing', 'creating', 'installing', 'ready', 'stopped', 'failed']);
export type AgentPodPhase = z.infer<typeof AgentPodPhase>;
export const AgentPod = z.object({
  engine: AgentPodEngine, folders: z.array(AgentPodFolder).max(MAX_POD_FOLDERS), phase: AgentPodPhase,
  /** What is happening now, or why setting it up failed. */
  detail: z.string().max(512).optional(),
});
export type AgentPod = z.infer<typeof AgentPod>;
/** An engine this computer can run pods with; `installed: false` is one GrantTap installs first. */
export const AgentPodEngineChoice = z.object({ engine: AgentPodEngine, installed: z.boolean() });
export type AgentPodEngineChoice = z.infer<typeof AgentPodEngineChoice>;

/** One account as `sessions.status` lists it (`agentAccounts`), for New Task. */
export const AgentAccountSummary = z.object({
  id: AgentAccountId, agent: AgentAccountAgent, label: AgentAccountLabel,
  authentication: AgentAccountAuthentication,
  /** Present for an account that runs in a pod (granttap-mcp 0.8.245+). */
  pod: AgentPod.optional(),
});
export type AgentAccountSummary = z.infer<typeof AgentAccountSummary>;

/** One account as the computer's management snapshot lists it (`accounts`). */
export const AgentAccountState = AgentAccountSummary.extend({
  activeRequests: z.number().int().nonnegative(),
  createdAt: z.number().finite(),
});
export type AgentAccountState = z.infer<typeof AgentAccountState>;
