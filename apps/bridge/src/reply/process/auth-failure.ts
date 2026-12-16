import { basename } from 'node:path';
import type { CodingAgent } from '../../../../../packages/protocol/schema';

/**
 * Provider phrases that mean its own login is missing or can no longer be used.
 * Claude Code reports an expired login as `Failed to authenticate: … Run
 * \`claude auth login\`` in its stream-json result while `claude auth status`
 * still says logged in, so the run itself is the evidence.
 */
const SIGN_IN_REQUIRED = new RegExp([
  String.raw`(?:^|\n)\s*(?:not (?:logged|signed) in\b|(?:error:\s*)?authentication required\b|(?:please\s+)?(?:sign|log) in (?:first|to (?:continue|use))\b|to sign in, open this url|failed to authenticate\b|oauth token has expired\b)`,
  String.raw`\brun\s+[\x60'"]?claude\s+(?:auth\s+)?login\b`,
  String.raw`\bplease run /login\b`,
  String.raw`"type"\s*:\s*"authentication_error"`,
].join('|'), 'i');

/**
 * A block page from the network protection in front of the provider, not an answer from the
 * provider about the login. Claude Code words it "Failed to authenticate. API Error: 403
 * Attention Required! | Cloudflare", which sent people to sign in again when the VPN was the cause.
 */
const NETWORK_BLOCK = /\b403\b[\s\S]{0,400}(?:attention required!?|just a moment\.\.\.|sorry, you have been blocked|\bcf-ray\b|\bcloudflare\b)/i;

/** The request never reached the provider's own service, so signing in again changes nothing. */
export function providerNetworkBlock(command: string, ...outputs: string[]): string | undefined {
  const text = outputs.join('\n').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
  if (!NETWORK_BLOCK.test(text)) return;
  const agent = providerAgent(command);
  const provider = agent ? PROVIDER_NAMES[agent] : 'The coding agent';
  return `${provider} could not reach its service: the request was blocked on the network (HTTP 403). This is not a sign-in problem. Check the VPN, proxy or network on the computer, then send the message again. This message has not been submitted to the agent.`;
}

export function providerAgent(command: string): CodingAgent | undefined {
  const executable = basename(command).toLowerCase();
  if (executable === 'agy' || executable.startsWith('antigravity')) return 'antigravity';
  if (/^kimi(?:\.(?:exe|cmd))?$/.test(executable)) return 'kimi';
  return executable.includes('grok') ? 'grok' : executable.includes('claude') ? 'claude'
    : executable.includes('codex') ? 'codex' : executable.includes('cursor') ? 'cursor' : undefined;
}

const PROVIDER_NAMES: Record<CodingAgent, string> = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok', cursor: 'Cursor',
  antigravity: 'Google Antigravity', kimi: 'Kimi Code' };

/** A native sign-in prompt before admission is actionable, not a minute-long delivery timeout. */
export function providerSignInFailure(command: string, ...outputs: string[]): string | undefined {
  const text = outputs.join('\n').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
  const agent = providerAgent(command);
  const antigravitySignIn = agent === 'antigravity' && /authentication required|not authenticated/i.test(text);
  // Kimi Code without a login has no model to run: "No model configured. Run `kimi` and use /login".
  const kimiSignIn = agent === 'kimi' && /no model configured|authentication (?:is )?not ready|use \/login/i.test(text);
  const codexSignIn = agent === 'codex'
    && /\b(?:token_revoked|refresh_token_(?:reused|expired))\b|\brefresh token (?:was|has been) revoked\b/i.test(text);
  const providerOwn = antigravitySignIn || kimiSignIn || codexSignIn;
  if ((!SIGN_IN_REQUIRED.test(text) && !providerOwn) || NETWORK_BLOCK.test(text)) return;
  const provider = agent ? PROVIDER_NAMES[agent] : 'the coding agent';
  if (agent === 'antigravity') return 'Sign-in required for Google Antigravity. Open agy on the computer and sign in.';
  return `Sign-in required for ${provider}. Tap Sign in in this chat, or open Devices, choose this computer, then Sign in for ${provider}. This message has not been submitted to the agent.`;
}

export function isSignInFailure(error: string): boolean { return error.startsWith('Sign-in required for '); }

/**
 * `claude auth status` keeps reporting a login whose token can no longer be
 * renewed, so Devices said "Signed in" while every phone message was refused.
 * A run refused for sign-in outranks that status until the provider signs in
 * again or completes a run.
 */
const refusedSignIns = new Set<CodingAgent>();
export const providerSignIns = {
  refused(agent: CodingAgent | undefined): void { if (agent) refusedSignIns.add(agent); },
  accepted(agent: CodingAgent | undefined): void { if (agent) refusedSignIns.delete(agent); },
  wasRefused(agent: CodingAgent): boolean { return refusedSignIns.has(agent); },
};

/** Match the provider's explicit diagnostic, not an arbitrary HTTP 402 from a tool. */
export function providerUsageFailure(stderr: string): string | undefined {
  if (!/\bGrok Build usage balance exhausted\b/i.test(stderr)) return;
  return 'Grok usage limit reached: Grok Build usage balance exhausted. Check your Grok usage before retrying.';
}

/**
 * A stream-json run ends with one `result` object. Its raw JSON, cut at 300
 * characters, reached the phone as a broken message; say what it reports.
 */
export function providerResultFailure(stdout: string): string | undefined {
  const lines = stdout.split('\n').map(line => line.trim()).filter(line => line.startsWith('{'));
  for (const line of lines.reverse()) {
    let row: Record<string, unknown>;
    try { row = JSON.parse(line); } catch { continue; }
    if (row.type !== 'result' && !('total_cost_usd' in row || 'stop_reason' in row)) continue;
    const said = [row.result, ...(Array.isArray(row.errors) ? row.errors : [])]
      .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .map(value => value.trim()).join(' ');
    const kind = typeof row.subtype === 'string' && row.subtype !== 'success'
      ? row.subtype.replace(/^error_/, '').replace(/_/g, ' ') : undefined;
    const reason = said || kind || (typeof row.stop_reason === 'string' ? `stop reason ${row.stop_reason}` : 'no reason given');
    return reason.slice(0, 300);
  }
  return undefined;
}

export function providerExitFailure(command: string, stderr: string, stdout: string, code: number | null): string {
  const said = providerResultFailure(stdout) ?? '';
  const blocked = providerNetworkBlock(command, stderr, said);
  if (blocked) return blocked;
  const signIn = providerSignInFailure(command, stderr, said);
  if (signIn) return signIn;
  const reported = stderr.trim() ? undefined : providerResultFailure(stdout);
  return providerUsageFailure(stderr)
    ?? (reported ? `${basename(command)} stopped with code ${code}: ${reported}`
      : `${command} exited with code ${code}: ${(stderr.trim() || stdout.trim()).slice(0, 300)}`);
}
