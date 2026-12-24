import { computerDisplayName } from "../../../../packages/core/computer-name";
import type {
  MachineLoad,
  SessionsStatus,
} from "../../../../packages/protocol/schema";
import type { AgentDiskUsage } from "./host/disk-usage";
import { agentDiskSampler } from "../workstation";
import type { AgentProcessLoad } from "./host/process-sampler";
import { sampleAgentProcesses } from "./host/process-sampler";
import { recordAgentLoad } from "./host/agent-load-history";
import { agentLanes } from "./mcp/refresh";
import { providerScanCost, type ProviderScanSample } from "./mcp/scan-cost";

export type MonitorSelfLoad = {
  cpuPercent: number;
  memoryBytes: number;
};

export const LOAD_WINDOW_MS = 30_000;

/** Average the monitor's cumulative CPU time over a stable Activity Monitor-like window. */
export function monitorLoadSampler(
  readCpu: () => NodeJS.CpuUsage = () => process.cpuUsage(),
  readMemory: () => number = () => process.memoryUsage().rss,
  now: () => number = () => Date.now(),
  windowMs: number = LOAD_WINDOW_MS,
): () => MonitorSelfLoad {
  let lastCpu = readCpu();
  let lastAt = now();
  let lastPercent = 0;
  return () => {
    const at = now();
    const elapsedMs = at - lastAt;
    if (elapsedMs >= windowMs) {
      const cpu = readCpu();
      const usedMs = (cpu.user - lastCpu.user + cpu.system - lastCpu.system) / 1_000;
      lastCpu = cpu;
      lastAt = at;
      lastPercent = Math.max(0, Math.round((usedMs / elapsedMs) * 1_000) / 10);
    }
    return { cpuPercent: lastPercent, memoryBytes: readMemory() };
  };
}

/** Build independent process, catalog, scan, and monitor measurements. */
export function buildMachineLoad(input: {
  status: SessionsStatus;
  processes: Record<string, AgentProcessLoad>;
  self: MonitorSelfLoad;
  scanCost?: Record<string, ProviderScanSample>;
  disk?: Record<string, AgentDiskUsage>;
  machine?: string;
  now?: number;
}): MachineLoad {
  const scanCost = input.scanCost ?? providerScanCost();
  const catalog = [...input.status.sessions, ...(input.status.history ?? [])];
  const unique = new Map(catalog.map((session) => [
    `${session.agent}\0${session.sessionId}`,
    session,
  ]));
  const sessionsByAgent = new Map<string, number>();
  const tokensByAgent = new Map<string, number>();
  const contextByAgent = new Map<string, number>();
  for (const session of unique.values()) {
    sessionsByAgent.set(session.agent, (sessionsByAgent.get(session.agent) ?? 0) + 1);
    tokensByAgent.set(
      session.agent,
      (tokensByAgent.get(session.agent) ?? 0) + session.tokensSession,
    );
    contextByAgent.set(
      session.agent,
      (contextByAgent.get(session.agent) ?? 0) + (session.contextTokensUsed ?? 0),
    );
  }
  const agents = new Set([
    ...sessionsByAgent.keys(),
    ...Object.keys(input.processes),
    ...Object.keys(scanCost),
  ]);
  return {
    type: "machine.load",
    machine: input.machine ?? computerDisplayName(),
    monitorCpuPercent: input.self.cpuPercent,
    monitorMemoryBytes: input.self.memoryBytes,
    agents: [...agents]
      .filter(Boolean)
      .map((agent) => ({
        agent,
        processes: input.processes[agent]?.processes ?? 0,
        cpuPercent: input.processes[agent]?.cpuPercent ?? 0,
        memoryBytes: input.processes[agent]?.memoryBytes ?? 0,
        topProcesses: input.processes[agent]?.groups ?? [],
        processList: input.processes[agent]?.rows ?? [],
        chats: input.processes[agent]?.chats ?? [],
        ...(input.disk?.[agent] ? { disk: input.disk[agent] } : {}),
        sessions: sessionsByAgent.get(agent) ?? 0,
        scanMs: scanCost[agent]?.durationMs ?? 0,
        tokensRecent: tokensByAgent.get(agent) ?? 0,
        contextTokens: contextByAgent.get(agent) ?? 0,
      }))
      .sort((a, b) => (b.cpuPercent - a.cpuPercent) || (b.scanMs - a.scanMs))
      .slice(0, 16),
    generatedAt: input.now ?? Date.now(),
  };
}

type LoadRelay = {
  send(
    payload: MachineLoad,
    to: "phone",
    options: { ttlMs: number; reliable: false },
  ): Promise<void>;
};

let latest: MachineLoad | undefined;
/** The last measurement, for a phone that asks. */
export const latestMachineLoad = (): MachineLoad | undefined => latest;

/** One line a person can grep in the helper log: what each agent weighed. */
export function describeLoad(load: MachineLoad): string {
  const agents = load.agents.map((agent) => {
    const memory = `${Math.round(agent.memoryBytes / 1_000_000)} MB`;
    const chats = agent.chats?.length ? ` in ${agent.chats.length} chats` : "";
    return `${agent.agent} ${agent.processes} procs ${agent.cpuPercent}% ${memory}${chats}`;
  });
  return `[load] ${agents.length > 0 ? agents.join(" · ") : "no agent processes"}`;
}

export const LOAD_LOG_INTERVAL_MS = 5 * 60_000;

/** Create one publisher so its monitor CPU baseline survives between reports. */
export function createMachineLoadPublisher(dependencies: {
  sampleProcesses?: typeof sampleAgentProcesses;
  sampleSelf?: () => MonitorSelfLoad;
  sampleDisk?: (agents: readonly string[]) => Record<string, AgentDiskUsage>;
  /** Told about a sample now and then, so the helper log says what was measured. */
  log?: (line: string) => void;
  now?: () => number;
} = {}) {
  const sampleProcesses = dependencies.sampleProcesses ?? sampleAgentProcesses;
  const sampleSelf = dependencies.sampleSelf ?? monitorLoadSampler();
  // Agent folders come from the last space summary, measured when the workstation
  // policy decides, rather than from a `du` of every folder every ten minutes.
  const sampleDisk = dependencies.sampleDisk ?? agentDiskSampler();
  const now = dependencies.now ?? Date.now;
  let loggedAt: number | undefined;
  let active: Promise<MachineLoad | undefined> | undefined;
  const logDue = (): boolean => {
    if (!dependencies.log || (loggedAt !== undefined && now() - loggedAt < LOAD_LOG_INTERVAL_MS)) return false;
    loggedAt = now();
    return true;
  };
  return (
    client: LoadRelay,
    status: SessionsStatus,
    intervalMs: number,
  ): Promise<MachineLoad | undefined> => {
    if (active) return active;
    active = (async () => {
      let processes: Record<string, AgentProcessLoad>;
      try {
        processes = await sampleProcesses();
      } catch {
        // The phone keeps the previous report until its TTL; zeros would read as every agent stopping.
        if (logDue()) dependencies.log?.("[load] process listing unavailable; the previous report stands");
        return undefined;
      }
      recordAgentLoad(processes, now(), agentLanes(status.sessions));
      const disk = sampleDisk(Object.keys(processes));
      const load = buildMachineLoad({ status, processes, self: sampleSelf(), disk });
      latest = load;
      if (logDue()) dependencies.log?.(describeLoad(load));
      await client.send(load, "phone", { ttlMs: intervalMs * 3, reliable: false });
      return load;
    })().finally(() => {
      active = undefined;
    });
    return active;
  };
}
