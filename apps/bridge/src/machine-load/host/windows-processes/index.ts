import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";
import type { ProcessRow } from "../process-sampler";

const run = promisify(execFile);

const readProcesses = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$properties = @('ProcessId', 'ParentProcessId', 'Name', 'ExecutablePath', 'CommandLine',
  'WorkingSetSize', 'KernelModeTime', 'UserModeTime', 'CreationDate')
$rows = @(Get-CimInstance -ClassName Win32_Process -Property $properties | ForEach-Object {
  [PSCustomObject]@{
    pid = $_.ProcessId
    ppid = $_.ParentProcessId
    executable = if ($_.ExecutablePath) { $_.ExecutablePath } else { $_.Name }
    command = $_.CommandLine
    rssBytes = [Double]$_.WorkingSetSize
    cpuTimeMs = ([Double]$_.KernelModeTime + [Double]$_.UserModeTime) / 10000
    started = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') }
  }
})
ConvertTo-Json -InputObject $rows -Compress
`;

type WindowsProcess = Omit<ProcessRow, "cpuPercent" | "elapsedMs"> & { startedAt?: number };

function parseProcesses(stdout: string): WindowsProcess[] {
  const data: unknown = JSON.parse(stdout.replace(/^\uFEFF/, ""));
  if (!Array.isArray(data)) throw new Error("invalid Windows process listing");
  const rows: WindowsProcess[] = [];
  for (const value of data) {
    if (!value || typeof value !== "object") continue;
    const { pid, ppid, executable, command, rssBytes, cpuTimeMs, started } = value;
    if (!Number.isSafeInteger(pid) || pid <= 0 || typeof executable !== "string" || !executable
        || !Number.isFinite(rssBytes) || rssBytes < 0 || !Number.isFinite(cpuTimeMs) || cpuTimeMs < 0) continue;
    const startedAt = typeof started === "string" ? Date.parse(started) : NaN;
    rows.push({
      pid, executable, command: typeof command === "string" && command ? command : executable,
      rssBytes, cpuTimeMs,
      ...(Number.isSafeInteger(ppid) && ppid > 0 ? { ppid } : {}),
      ...(Number.isFinite(startedAt) ? { startedAt } : {}),
    });
  }
  if (rows.length === 0 && data.length > 0) throw new Error("invalid Windows process rows");
  return rows;
}

async function readWindowsProcesses(): Promise<string> {
  const system = process.env.SystemRoot || "C:\\Windows";
  const executable = win32.join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { stdout } = await run(executable, ["-NoProfile", "-NonInteractive", "-Command", readProcesses],
    { encoding: "utf8", maxBuffer: 4_000_000, timeout: 5_000, windowsHide: true });
  return stdout;
}

/** Between observations CPU is measured per core, as on the POSIX reader. */
export function createWindowsProcessSampler(read = readWindowsProcesses, now = Date.now) {
  let previous = new Map<number, WindowsProcess>();
  let sampledAt = 0;
  return async (): Promise<ProcessRow[]> => {
    const rows = parseProcesses(await read());
    const currentAt = now();
    const interval = currentAt - sampledAt;
    const current = new Map(rows.map((row) => [row.pid, row]));
    const result = rows.map(({ startedAt, ...row }) => {
      const before = previous.get(row.pid);
      const cpu = row.cpuTimeMs ?? 0;
      const elapsedMs = startedAt == null ? undefined : Math.max(0, currentAt - startedAt);
      const beforeCpu = before?.cpuTimeMs ?? 0;
      const canCompare = before != null && startedAt != null && before.startedAt === startedAt
        && interval > 0 && beforeCpu <= cpu;
      const cpuPercent = canCompare ? (cpu - beforeCpu) * 100 / interval
        : elapsedMs ? cpu * 100 / elapsedMs : 0;
      const parent = row.ppid == null ? undefined : current.get(row.ppid);
      if (startedAt != null && parent?.startedAt != null && parent.startedAt > startedAt) delete row.ppid;
      return { ...row, cpuPercent, ...(elapsedMs == null ? {} : { elapsedMs }) };
    });
    previous = current;
    sampledAt = currentAt;
    return result;
  };
}

export const sampleWindowsProcessRows = createWindowsProcessSampler();
