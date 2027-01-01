import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { WorkstationSnapshot, type CodingAgent, type DeviceManagementSnapshot } from '../../../../packages/protocol/schema';
import { configDir } from '../config/runtime/paths';
import { observedComputerId } from '../mesh/identity/computer';
import { automaticUpdatesAllowed } from '../runtime-updates/preferences/storage.mjs';
import { newerVersion, readState, runtimeVersion, validRuntime } from '../runtime-updates/selection.mjs';
import { latestRelease, trustedRelease } from '../runtime-updates/registry';
import { checkForRuntimeUpdate } from '../runtime-updates';
import { holdSentence, readHoldState } from '../runtime-updates/drain/state';
import { binaryVersion } from '../tools/version';
import { antigravityStatus } from '../providers/antigravity/status';
import { kimiStatus } from '../providers/kimi/status';
import { providerCommand, providerAuthentication, installedProvider, providerEnvironment } from './provider-command';
import { computerCacheStatus } from './cache';
import { providerLogins } from './login';
import { ownedAccountProcesses, ownedProviderProcesses } from '../reply/process';
import { agentAccountStates } from '../agent-accounts';
import { POD_AGENTS, podEngineChoices } from '../agent-pods';
import { prepareRuntimeRestart, stopOwnedChildren } from './runtime-restart';
import { approvalsStatus } from '../approvals/state';
import { inspectTool, updateTool } from '../tools/updater';
import { slashed, spawnTool } from '../tools/launch';
import { installSupported, installTool } from '../tools/installer';
import { phonesFor } from '../paired-phones';
import { workstationSnapshot } from '../workstation';

export const runtimeRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const runtimeEpoch = randomUUID();
// The phone keeps the latest observedAt. A progress reply must never displace a full
// reading from this process, including a sign-in confirmed since the last refresh.
const runtimeStartedAt = Date.now();
const agents: CodingAgent[] = ['grok', 'claude', 'codex', 'cursor', 'antigravity', 'kimi'];
/** Agents a phone before build 395 accepts in `providers`; the rest go in `moreProviders`. */
const FIRST_PROVIDERS: readonly CodingAgent[] = ['grok', 'claude', 'codex', 'cursor', 'antigravity'];

/** Installed from npm, not a checkout: `node_modules` in its path, with either separator (Windows: `\`). */
export function installedRuntime(root = runtimeRoot): boolean {
  return slashed(root).includes('/node_modules/');
}

export function runtimeRestartSupported(): boolean {
  if (process.platform !== 'darwin' || !process.getuid || !installedRuntime()) return false;
  return ['com.granttap.monitor', 'com.granttap.mcp-http'].every(label => {
    try {
      const plist = readFileSync(join(homedir(), 'Library', 'LaunchAgents', label + '.plist'), 'utf8');
      return plist.includes('<string>' + label + '</string>') && plist.includes('/granttap-mcp/bin/granttap-mcp.mjs')
        && plist.includes('<key>KeepAlive</key>');
    } catch { return false; }
  });
}

export function maintenanceIdle(): boolean {
  return !providerLogins.active() && approvalsStatus().pending.length === 0
    && agents.every(agent => ownedProviderProcesses(providerCommand(agent)).length === 0);
}

const RELEASE_CHECK_MS = 60 * 60_000;
let knownRelease: { at: number; version?: string } = { at: 0 };

/** The phone offers an update from this answer; a registry problem only hides the offer. */
async function availableRuntimeVersion(): Promise<string | undefined> {
  if (Date.now() - knownRelease.at >= RELEASE_CHECK_MS) {
    knownRelease = { at: Date.now(), version: knownRelease.version };
    try {
      const release = await latestRelease();
      if (trustedRelease(release)) knownRelease.version = release.version;
    } catch { /* Keep what was last known. */ }
  }
  const version = knownRelease.version;
  return version && newerVersion(version, runtimeVersion(runtimeRoot)) ? version : undefined;
}

function runtimeStatus(observedAt: number) {
  const directory = join(configDir(), 'runtime-updates');
  const selected = readState(directory);
  const hold = readHoldState(directory);
  return { computerId: observedComputerId(), computerName: hostname(), observedAt,
    runtimeVersion: runtimeVersion(runtimeRoot), runtimeEpoch, selectedRuntimeVersion: selected.version,
    ...(hold ? { runtimeUpdateHold: { ...hold, summary: holdSentence(hold).slice(0, 1_000) } } : {}),
    automaticUpdatesEnabled: automaticUpdatesAllowed(directory),
    runtimeUpdateSupported: installedRuntime() && !selectionDisabled(), runtimeRestartSupported: runtimeRestartSupported() };
}

/** Answer from local installation facts before starting CLI, network or disk usage checks. */
export function initialStatus(): DeviceManagementSnapshot {
  const providers = agents.map(agent => {
    const command = providerCommand(agent);
    const installed = installedProvider(command);
    return { agent, installed, version: command ? binaryVersion(command) : undefined,
      authentication: installed ? 'unknown' as const : 'not-installed' as const,
      loginSupported: installed, restartSupported: installed, activeRequests: ownedProviderProcesses(command).length };
  });
  return { ...runtimeStatus(runtimeStartedAt), cache: [], cacheMeasured: false,
    providers: providers.filter(item => FIRST_PROVIDERS.includes(item.agent)),
    moreProviders: providers.filter(item => !FIRST_PROVIDERS.includes(item.agent)) };
}

/** `requester` is the phone asking; the phones it is shown mark it as "this phone". */
export async function managementSnapshot(requester?: string, options: { refreshCache?: boolean } = {}): Promise<DeviceManagementSnapshot> {
  const observedAt = Date.now();
  const pendingProviders = Promise.all(agents.map(async agent => {
    const command = providerCommand(agent);
    const authentication = await providerAuthentication(agent, command);
    const installed = authentication !== 'not-installed';
    const status = agent === 'antigravity' && command && installed
      ? await antigravityStatus(command, providerEnvironment())
      : { version: command && installed ? binaryVersion(command) : undefined,
        ...(agent === 'kimi' && command && installed ? await kimiStatus(command, providerEnvironment()) : {}) };
    return { agent, installed, ...status, authentication,
      loginSupported: installed, restartSupported: installed,
      updateSupported: installed && inspectTool(agent, providerEnvironment()).update != null,
      installSupported: installSupported(agent, installed),
      activeRequests: ownedProviderProcesses(command).length };
  }));
  const [allProviders, available, cache, workstation, accounts] = await Promise.all([
    pendingProviders, availableRuntimeVersion(), computerCacheStatus(runtimeRoot, configDir(), options.refreshCache), readWorkstation(),
    agentAccountStates({ activeRuns: ownedAccountProcesses }),
  ]);
  const podEngines = podEngineChoices();
  const providers = allProviders.filter(item => FIRST_PROVIDERS.includes(item.agent));
  const moreProviders = allProviders.filter(item => !FIRST_PROVIDERS.includes(item.agent));
  return { ...runtimeStatus(observedAt), availableRuntimeVersion: available,
    ...cache, providers, moreProviders, accounts, podEngines, podAgents: podEngines.length ? [...POD_AGENTS] : [],
    ...(requester ? { phones: readPhones(requester) } : {}),
    ...workstation };
}

/** Load and the last space summary; a failure leaves the rest of the status intact. */
async function readWorkstation(): Promise<Pick<DeviceManagementSnapshot, 'workstation'>> {
  try {
    const parsed = WorkstationSnapshot.safeParse(await workstationSnapshot());
    return parsed.success ? { workstation: parsed.data } : {};
  } catch { return {}; }
}

function readPhones(requester: string): DeviceManagementSnapshot['phones'] {
  try { return phonesFor(requester); } catch { return []; }
}

function selectionDisabled(): boolean {
  return process.env.GRANTTAP_DISABLE_AUTO_UPDATE === '1' || process.env.GRANTTAP_LOCAL === '1';
}

export async function updateRuntime(options: {
  root?: string; stateDirectory?: string; latest?: typeof latestRelease;
} = {}): Promise<string> {
  const root = options.root ?? runtimeRoot;
  if (!installedRuntime(root)) throw Error('This MCP runs from a development checkout. After active tasks finish, '
    + 'open a terminal on this computer and run npm install -g granttap-mcp@latest then granttap setup. '
    + 'Keep the existing phone pairing.');
  if (selectionDisabled()) throw Error('MCP updates are disabled by the service configuration on this computer.');
  const stateDirectory = options.stateDirectory ?? join(configDir(), 'runtime-updates');
  const current = runtimeVersion(root);
  let checked: string | undefined;
  await checkForRuntimeUpdate({ root, stateDirectory, idle: maintenanceIdle, manual: true,
    latest: async () => {
      const release = await (options.latest ?? latestRelease)();
      if (!trustedRelease(release)) throw Error('Could not verify the published MCP release.');
      checked = release.version;
      return release;
    } });
  if (!checked) throw Error('An MCP update is in progress or the installer is unavailable. Try again later.');
  if (!newerVersion(checked, current)) return `No newer published MCP is available. Running ${current}.`;
  const state = readState(stateDirectory);
  if (state.rejectedVersion === checked) throw Error(`MCP ${checked} failed to start previously. The current version is retained.`);
  if (!state.version || newerVersion(checked, state.version) || !validRuntime(state.root, stateDirectory, state.version)) {
    throw Error('No MCP update was selected. Check the installation on this computer.');
  }
  return `MCP ${state.version} is selected. Running ${current}. Restart MCP after active tasks finish to switch versions.`;
}

const ownedRuns = () => agents.flatMap(agent => ownedProviderProcesses(providerCommand(agent)));

/** Stops GrantTap's own runs only when the phone confirmed it; see `prepareRuntimeRestart`. */
export function prepareRestart(interrupt: boolean): Promise<void> {
  return prepareRuntimeRestart({ supported: runtimeRestartSupported, signingIn: () => providerLogins.active(),
    pendingDecisions: () => approvalsStatus().pending.length, activeRuns: ownedRuns, stop: stopOwnedChildren }, interrupt);
}

/** A detached, fixed command survives the monitor exiting. No phone-supplied command or path is executed. */
export function restartRuntime(): void {
  if (!runtimeRestartSupported()) throw Error('Managed MCP services are not installed on this computer.');
  const domain = 'gui/' + process.getuid!();
  const script = `setTimeout(() => { const { spawnSync } = require('node:child_process');
    for (const label of ['com.granttap.mcp-http','com.granttap.monitor'])
      spawnSync('/bin/launchctl',['kickstart','-k',${JSON.stringify(domain)}+'/'+label],{stdio:'ignore',timeout:10000}); }, 1200);`;
  const child = spawn(process.execPath, ['-e', script], { detached: true, stdio: 'ignore' });
  child.unref();
}

export async function restartProvider(agent: CodingAgent, interrupt = false): Promise<string> {
  const command = providerCommand(agent);
  if (!command || !installedProvider(command)) throw Error('This provider is not installed on the computer.');
  if (providerLogins.active()) throw Error('Finish sign-in before restarting a provider.');
  const children = ownedProviderProcesses(command);
  if (children.length && !interrupt) throw Error('This provider has active GrantTap requests. Confirm interruption before restarting.');
  await stopOwnedChildren(children);
  await startsCleanly(command);
  return 'A fresh provider CLI started successfully. The next message starts a new GrantTap connection to it.';
}

/** The provider answers `--version` within 15 s, started the way this platform can (`../tools/launch`). */
function startsCleanly(command: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawnTool(command, ['--version'], { env: providerEnvironment(), stdio: ['ignore', 'ignore', 'ignore'] });
    const timer = setTimeout(() => { child.kill(); reject(Error('The provider did not answer within 15 seconds.')); }, 15_000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(Error(`The provider exited with code ${code}.`)); });
  });
}

/** A missing agent from its vendor's own installer; the phone chose only which one. */
export async function installProvider(agent: CodingAgent): Promise<string> {
  if (providerLogins.active()) throw Error('Finish provider sign-in before installing coding tools.');
  const env = providerEnvironment(agent);
  const command = agent === 'codex' ? providerCommand(agent) : undefined;
  // An npm launcher can remain while its platform package is gone. Its updater repairs that installation.
  const repair = command && installedProvider(command, env)
    && await providerAuthentication(agent, command) === 'not-installed';
  const outcome = repair ? await updateTool(agent, env) : await installTool(agent, env);
  if (!outcome.ok) throw Error(outcome.output ? `${outcome.message} ${lastLine(outcome.output)}` : outcome.message);
  if (agent === 'codex' && await providerAuthentication('codex') === 'not-installed') {
    throw Error('The installer finished but this computer still could not start Codex CLI.');
  }
  return outcome.message;
}

/** The installer's last words, which usually say why it stopped; never a line that could carry a credential. */
function lastLine(output: string): string {
  const line = output.split(/\r?\n/).map(value => value.trim()).filter(Boolean).pop()?.slice(0, 300) ?? '';
  return /token|secret|password|key|auth/i.test(line) ? '' : line;
}

export async function updateProvider(agent: CodingAgent): Promise<string> {
  if (providerLogins.active()) throw Error('Finish provider sign-in before updating coding tools.');
  if (ownedProviderProcesses(providerCommand(agent)).length) throw Error('Finish this provider’s active GrantTap requests before updating it.');
  const outcome = await updateTool(agent, providerEnvironment());
  if (!outcome.ok) throw Error(outcome.message);
  return outcome.message;
}
