import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import type { CodingAgent } from '../../../../packages/protocol/schema';
import { executableOnPath, resolveClaudeBinary } from '../providers/claude-bin';
import { codexEnvironment, resolveCodexExecutionBinary } from '../providers/codex-bin';
import { antigravityBinary } from "../providers/antigravity/binary";
import { kimiBinary } from "../providers/kimi/binary";
import { kimiAuthentication } from "../providers/kimi/account";
import { resolveGrokBinary } from '../providers/grok-bin';
import { resolveCursorAgentBin } from '../reply/process/cursor-agent-bin';
import { providerSignIns } from '../reply/process/auth-failure';
import { hasDirectory, runnableExecutable, spawnTool } from '../tools/launch';

export function providerCommand(agent: CodingAgent): string | undefined {
  switch (agent) {
    case 'claude': return resolveClaudeBinary().path;
    case 'codex': return resolveCodexExecutionBinary();
    case 'grok': return resolveGrokBinary();
    case 'cursor': return resolveCursorAgentBin();
    case 'antigravity': return antigravityBinary();
    case 'kimi': return kimiBinary();
  }
}

export function providerEnvironment(agent?: CodingAgent): NodeJS.ProcessEnv {
  const node = dirname(process.execPath);
  const env = { ...process.env, PATH: [node, process.env.PATH ?? process.env.Path ?? ''].join(delimiter),
    NO_COLOR: '1', FORCE_COLOR: '0', DISABLE_AUTOUPDATER: '1', GROK_DISABLE_AUTOUPDATER: '1' };
  return agent === 'codex' ? codexEnvironment(env) : env;
}

export function loginArguments(agent: CodingAgent): string[] {
  if (agent === 'grok' || agent === 'codex') return ['login', '--device-auth'];
  // agy prints Google's sign-in page and reads back the code Google shows after it.
  if (agent === 'antigravity') return ['login', '--no-browser'];
  // Kimi Code's device login prints its page and code, then finishes once the person approves it there.
  if (agent === 'kimi') return ['login'];
  return agent === 'claude' ? ['auth', 'login'] : ['login'];
}

/** Only known provider entry points are offered; loopback callbacks and token URLs are never relayed. */
export function allowedLoginURL(agent: CodingAgent, value: string): string | undefined {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password) return;
    if ([...u.searchParams.keys()].some(k => /^(access_token|refresh_token|id_token|client_secret)$/i.test(k))) return;
    const domains: Record<CodingAgent, string[]> = {
      antigravity: ['accounts.google.com'], grok: ['grok.com', 'x.ai'], codex: ['openai.com', 'chatgpt.com'],
      claude: ['claude.ai', 'claude.com', 'anthropic.com'], cursor: ['cursor.com', 'cursor.sh'],
      kimi: ['kimi.com', 'kimi.ai', 'moonshot.cn'],
    };
    if (domains[agent].some(domain => u.hostname === domain || u.hostname.endsWith('.' + domain))) return u.href;
    if (agent === 'grok' && process.env.GROK_OIDC_ISSUER
      && new URL(process.env.GROK_OIDC_ISSUER).hostname === u.hostname) return u.href;
  } catch { /* malformed or non-provider output */ }
}

/** A bare name counts only when PATH has it: never a file or folder of that name where the monitor runs. */
export function installedProvider(command: string | undefined, env = process.env): boolean {
  const path = !command ? undefined : hasDirectory(command) ? command : executableOnPath(command, env);
  return path != null && runnableExecutable(path);
}

type Authentication = 'signed-in' | 'signed-out' | 'unknown' | 'not-installed';

/** Presence is reported separately from a successful agent turn; credentials never leave their native store. */
export async function providerAuthentication(agent: CodingAgent, command = providerCommand(agent)): Promise<Authentication> {
  const reported = await reportedAuthentication(agent, command);
  // A sign-in refusal from a turn outweighs a status the provider gave, or could not give.
  return (reported === 'signed-in' || reported === 'unknown') && providerSignIns.wasRefused(agent) ? 'signed-out' : reported;
}

/** What the provider's own status command reports, run with `env` (an extra Claude Code account's folder, say). */
export async function reportedAuthentication(agent: CodingAgent, command: string | undefined,
  env: NodeJS.ProcessEnv = providerEnvironment()): Promise<Authentication> {
  if (!command || !installedProvider(command, env)) return 'not-installed';
  if (agent === 'kimi') return kimiAuthentication(env);
  const launchEnv = agent === 'codex' ? codexEnvironment(env) : env;
  if (agent === 'grok') {
    try {
      const file = join(process.env.GRANTTAP_GROK_DIR ?? process.env.GROK_HOME ?? join(homedir(), '.grok'), 'auth.json');
      const data = JSON.parse(readFileSync(file, 'utf8'));
      return Object.values(data).some(value => value && typeof value === 'object'
        && typeof (value as { key?: unknown }).key === 'string') ? 'signed-in' : 'signed-out';
    } catch { return process.env.XAI_API_KEY ? 'signed-in' : 'unknown'; }
  }
  const args = agent === 'claude' ? ['auth', 'status', '--json']
    : agent === 'codex' ? ['login', 'status'] : agent === 'antigravity' ? ['login', '--status'] : ['status'];
  return new Promise(resolve => {
    let done = false, output = '';
    let child: ReturnType<typeof spawnTool>;
    try { child = spawnTool(command, args, { env: launchEnv, stdio: ['ignore', 'pipe', 'pipe'] }); } catch { return resolve('unknown'); }
    const finish = (value: Authentication) => {
      if (done) return; done = true; clearTimeout(timer); resolve(value);
    };
    const timer = setTimeout(() => { child.kill('SIGTERM'); finish('unknown'); }, 8_000);
    child.stdout?.setEncoding('utf8'); child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', chunk => { output = (output + chunk).slice(-16_384); });
    child.stderr?.on('data', chunk => { output = (output + chunk).slice(-16_384); });
    child.on('error', () => finish(installedProvider(command, launchEnv) ? 'unknown' : 'not-installed'));
    child.on('close', code => {
      if (agent === 'claude') {
        try {
          const value = JSON.parse(output);
          if (typeof value.loggedIn === 'boolean') return finish(value.loggedIn ? 'signed-in' : 'signed-out');
        } catch { /* an old CLI can only provide unknown status */ }
      }
      if (agent === 'codex') return finish(codexAuthentication(code, output));
      // `agy login --status` exits 0 when signed in and 1 otherwise; anything else is its own failure.
      if (agent === 'antigravity') return finish(code === 0 ? 'signed-in' : code === 1 ? 'signed-out' : 'unknown');
      if (/not logged|not signed|unauthenticated/i.test(output)) return finish('signed-out');
      finish(code === 0 && /logged in|authenticated|signed in/i.test(output) ? 'signed-in' : 'unknown');
    });
  });
}

/** Codex writes login status on stderr. A wrapper can exit successfully while reporting no login. */
function codexAuthentication(code: number | null, output: string): Authentication {
  if (/missing optional dependency @openai\/codex(?:-[a-z0-9-]+)?\b/i.test(output)) return 'not-installed';
  if (/^\s*not (?:logged|signed) in\b/im.test(output)) return 'signed-out';
  return code === 0 && /^\s*logged in using \S/im.test(output) ? 'signed-in' : 'unknown';
}
