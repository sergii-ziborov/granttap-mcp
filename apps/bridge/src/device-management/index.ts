import { createHash } from 'node:crypto';
import type { RelayClient } from '../../../../packages/core/relay-client';
import type { DeviceManagementRequest, DeviceManagementResult } from '../../../../packages/protocol/schema';
import { loadConfig, machineConfigPath } from '../config';
import { observedComputerId } from '../mesh/identity/computer';
import { clearComputerCache } from './cache';
import { providerLogins } from './login';
export { providerLogins } from './login';
import { initialStatus, installProvider, managementSnapshot, maintenanceIdle, prepareRestart, restartProvider, restartRuntime, runtimeRoot,
  updateRuntime, updateProvider } from './maintenance';
import { isPhoneAction, planPhoneChange } from '../paired-phones';
import { scanWorkstation, setWorkstationSettings } from '../workstation';
import { AGENT_NAMES, agentAccount, changeAgentAccount, isAccountAction } from '../agent-accounts';
import { readyPod } from '../agent-pods';
import { ownedAccountProcesses } from '../reply/process';

type Send = (result: DeviceManagementResult) => Promise<void>;
type Entry = { fingerprint: string; result?: DeviceManagementResult; pending?: Promise<void>; at: number; ttl: number };
const requests = new Map<string, Entry>();
let mutating = false;
export function deviceManagementWorkActive(): boolean { return [...requests.values()].some(entry => entry.pending != null); }

function statusTrace(request: DeviceManagementRequest, started: number, event: string): void {
  if (request.action === 'status' && process.env.GRANTTAP_STATUS_DIAGNOSTICS === '1') {
    console.error(`[monitor] device status ${event} in ${Date.now() - started} ms`);
  }
}

export async function handleDeviceManagement(client: RelayClient, request: DeviceManagementRequest,
  peer: string | undefined): Promise<boolean> {
  const started = Date.now();
  const reject = (reason: string) => { statusTrace(request, started, reason); return false; };
  if (!peer) return reject('missing peer');
  if (!Number.isFinite(request.createdAt) || Math.abs(started - request.createdAt) > 120_000) return reject('expired');
  const machine = loadConfig(machineConfigPath());
  if (machine.role !== 'machine' || machine.room !== client.room
    || (machine.peerPublicKey !== peer && !machine.extraPeerPublicKeys?.includes(peer))) return reject('unpaired');
  const computerId = observedComputerId();
  if (request.computerId != null && request.computerId !== computerId) return reject('wrong computer');
  // Only encrypted read snapshots may wait for this phone to reconnect. Never retain a sign-in or mutation.
  const send: Send = async value => {
    const reliable = value.action === 'status' && !!value.snapshot && !value.login;
    try {
      await client.sendToPeer(value, peer, { reliable, urgent: true, ttlMs: 60_000 });
      if (value.action === 'status') statusTrace(request, started, value.phase + ' written');
    } catch (error) {
      statusTrace(request, started, 'write interrupted');
      throw error;
    }
  };
  const key = client.room + ':' + peer + ':' + request.requestId;
  const fingerprint = createHash('sha256').update(JSON.stringify(request)).digest('hex');
  for (const [k, value] of requests) if (Date.now() - value.at > value.ttl && !value.pending) requests.delete(k);
  const previous = requests.get(key);
  if (previous) {
    if (previous.fingerprint !== fingerprint) return reject('reused id');
    if (previous.pending && (request.action !== 'status' || !previous.result)) await previous.pending;
    if (previous.result) await send(previous.result);
    return true;
  }
  if (requests.size >= 128) return reject('busy');
  if (request.action === 'status' && request.operationId) {
    const old = requests.get(client.room + ':' + peer + ':' + request.operationId)?.result;
    if (old && old.action !== 'status' && !old.action.startsWith('provider-login')) await send(old);
  }
  const entry: Entry = { fingerprint, at: Date.now(), ttl: request.action === 'status' ? 60_000 : 15 * 60_000 };
  requests.set(key, entry);
  const report: Send = async result => {
    entry.result = result;
    // Keep a completed reading available for retries even if this socket closed during the probes.
    if (result.action === 'status' && result.phase === 'completed') await send(result).catch(() => {});
    else await send(result);
  };
  if (request.action === 'status') {
    statusTrace(request, started, 'accepted');
    try {
      entry.pending = report({ type: 'device.manage.result', requestId: request.requestId, computerId,
        action: request.action, agent: request.agent, phase: 'running', message: 'Reading this computer…',
        createdAt: Date.now(), snapshot: initialStatus() });
      // The incoming request can be acknowledged as soon as the first answer is on its way.
      await entry.pending;
    } catch {
      requests.delete(key);
      return reject('first answer unavailable');
    }
  }
  entry.pending = execute(request, { room: client.room, peer }, computerId, report)
    .catch(async () => { /* disconnected phones recover with a new status request */ })
    .finally(() => { entry.pending = undefined; });
  // Commands run independently of message delivery; repeated taps reuse their operation.
  return true;
}

async function execute(request: DeviceManagementRequest, origin: { room: string; peer: string }, computerId: string,
  send: Send): Promise<void> {
  const scope = origin.room + ':' + origin.peer;
  const base = { type: 'device.manage.result' as const, requestId: request.requestId, computerId,
    action: request.action, agent: request.agent };
  const result = (phase: DeviceManagementResult['phase'], message: string): DeviceManagementResult =>
    ({ ...base, phase, message, createdAt: Date.now() });
  // A space summary only reads, and may take minutes: it must not hold back an update or restart.
  const exclusive = request.action !== 'status' && !request.action.startsWith('provider-login')
    && !request.action.startsWith('workstation-');
  if (exclusive && mutating) { await send(result('failed', 'Another computer maintenance action is in progress.')); return; }
  if (exclusive) mutating = true;
  try {
    if (request.action.startsWith('provider-login')) { await signIn(request, scope, send, result); return; }
    if (request.action === 'status') providerLogins.replay(scope);
    else await send(result('running', 'Working on this computer…'));
    let message = 'Computer status refreshed.';
    let removedPhoneIds: string[] | undefined;
    if (isPhoneAction(request.action)) {
      const change = planPhoneChange(request, origin.peer, origin.room);
      if (change.selfOutcome) {
        // Once its key is gone this phone can no longer be answered, so it hears first and the key goes after.
        await send({ ...result('completed', change.selfOutcome.message), removedPhoneIds: change.selfOutcome.removedPhoneIds });
        change.commit(); return;
      }
      ({ message, removedPhoneIds } = change.commit());
    } else if (request.action === 'workstation-scan') {
      await send(result('running', 'Measuring where the space went…'));
      const space = await scanWorkstation('manual');
      message = space ? 'Disk space measured.' : 'This computer could not measure its disk now.';
    } else if (request.action === 'workstation-settings') {
      setWorkstationSettings(request.workstation!);
      message = request.workstation!.automaticScan === 'off'
        ? 'Automatic space checks are off; Measure now still works.' : 'Space is checked when it matters.';
    } else if (request.action === 'clear-cache') {
      if (!maintenanceIdle()) throw Error('Finish active requests and sign-in before clearing computer caches.');
      const bytes = await clearComputerCache(runtimeRoot);
      message = `Cleared ${(bytes / 1024 / 1024).toFixed(1)} MB of disposable cache.`;
    } else if (request.action === 'runtime-update' || request.action === 'runtime-install') {
      message = await updateRuntime();
    } else if (isAccountAction(request.action)) {
      message = changeAgentAccount(request, { activeRuns: ownedAccountProcesses,
        signingIn: id => providerLogins.activeForAccount(id) });
    } else if (request.action === 'provider-restart') {
      message = await restartProvider(request.agent!, request.interruptActiveTasks);
    } else if (request.action === 'provider-update') {
      message = await updateProvider(request.agent!);
    } else if (request.action === 'provider-install') {
      await send(result('running', 'Installing on this computer… This can take a few minutes.'));
      message = await installProvider(request.agent!);
    } else if (request.action === 'runtime-restart') {
      // The phone waits for a different runtimeEpoch, rather than treating this acknowledgement as a restart.
      await prepareRestart(request.interruptActiveTasks === true);
      await send(result('waiting', 'Restart requested. Waiting for MCP to reconnect…'));
      restartRuntime(); return;
    }
    await send({ ...result('completed', message), snapshot: await managementSnapshot(origin.peer, {
      refreshCache: request.action === 'clear-cache',
    }),
      ...(removedPhoneIds ? { removedPhoneIds } : {}) });
  } catch (error) {
    await send(result('failed', error instanceof Error ? error.message.slice(0, 512) : 'This action failed on the computer.'));
  } finally { if (exclusive) mutating = false; }
}

/** A provider's own sign-in, code or cancel; with `account`, for that extra account of the provider. */
async function signIn(request: DeviceManagementRequest, scope: string, send: Send,
  result: (phase: DeviceManagementResult['phase'], message: string) => DeviceManagementResult): Promise<void> {
  const account = agentAccount(request.account);
  if (request.account && !account && request.action === 'provider-login') {
    const name = AGENT_NAMES[request.agent as keyof typeof AGENT_NAMES] ?? 'agent';
    await send(result('failed', `This ${name} account is no longer on this computer.`));
    return;
  }
  if (account?.pod && request.action === 'provider-login') {
    // The pod's container must run to sign in there; a stopped engine is started first.
    try { await readyPod({ ...account, pod: account.pod }); } catch (error) {
      await send(result('failed', (error as Error).message.slice(0, 512)));
      return;
    }
  }
  const emit = (login: NonNullable<DeviceManagementResult['login']>) => {
    const phase = login.phase === 'signed-in' || login.phase === 'cancelled' ? 'completed'
      : login.phase === 'failed' || login.phase === 'expired' ? 'failed' : 'waiting';
    void send({ ...result(phase, login.message), login }).catch(() => {});
  };
  const login = request.action === 'provider-login' ? providerLogins.start(scope, request.agent!, emit, account)
    : request.action === 'provider-login-code'
      ? providerLogins.code(scope, request.agent!, request.operationId!, request.code!, request.account)
      : providerLogins.cancel(scope, request.agent!, request.operationId ?? '', request.account);
  await send({ ...result('waiting', login.message), login });
}
