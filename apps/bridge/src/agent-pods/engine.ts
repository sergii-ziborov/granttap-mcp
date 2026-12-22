import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AgentPodEngine, AgentPodEngineChoice } from "../../../../packages/protocol/schema";
import { executableOnPath } from "../providers/claude-bin";
import { execFileTool } from "../tools/launch";

/** A refusal whose message the phone shows as it is. */
export class PodRefused extends Error {}

/** Where Homebrew, Podman Desktop and Docker Desktop put their command, beside PATH. */
const EXTRA_PATHS = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/podman/bin", "/Applications/Docker.app/Contents/Resources/bin"];

/** `code`: the exit code, which `podman exec` passes on from the command it ran; absent when it was killed. */
export type EngineResult = { ok: boolean; stdout: string; stderr: string; code?: number };
export type EngineRunner = (command: string, args: string[], timeoutMs: number) => Promise<EngineResult>;

/** Runs an engine command with no shell; its output stays on this computer. */
export const runCommand: EngineRunner = (command, args, timeoutMs) => new Promise(resolve => execFileTool(command, args,
  { timeout: timeoutMs, maxBuffer: 4_000_000, windowsHide: true, env: { ...process.env, PATH: pathWithExtras() } },
  (error, stdout, stderr) => resolve({ ok: !error, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""),
    ...exitCode(error) })));

function exitCode(error: Error | null): { code?: number } {
  const code = (error as { code?: unknown } | null)?.code;
  return !error ? { code: 0 } : typeof code === "number" ? { code } : {};
}

function pathWithExtras(env = process.env): string {
  return [...(env.PATH ?? "").split(":").filter(Boolean), ...EXTRA_PATHS].join(":");
}

/** `GRANTTAP_POD_ENGINE_DIR` confines the search to one folder, so tests never reach a real engine. */
export function engineBinary(engine: AgentPodEngine, env = process.env): string | undefined {
  const only = env.GRANTTAP_POD_ENGINE_DIR;
  if (only) return existsSync(join(only, engine)) ? join(only, engine) : undefined;
  return executableOnPath(engine, env, EXTRA_PATHS);
}

/**
 * What pods can run with here: an installed Podman or Docker, or Podman that GrantTap installs through Homebrew.
 * Windows has none yet: its paths would need translating into the engine's Linux machine.
 */
export function podEngineChoices(env = process.env, platform = process.platform): AgentPodEngineChoice[] {
  if (platform === "win32") return [];
  const choices: AgentPodEngineChoice[] = (["podman", "docker"] as const)
    .filter(engine => engineBinary(engine, env)).map(engine => ({ engine, installed: true }));
  if (!choices.length && platform === "darwin" && !env.GRANTTAP_POD_ENGINE_DIR && executableOnPath("brew", env, EXTRA_PATHS)) {
    choices.push({ engine: "podman", installed: false });
  }
  return choices;
}

/** The engine a new pod uses: the one asked for when it can run here, else Podman, else Docker. */
export function chooseEngine(asked: AgentPodEngine | undefined, choices = podEngineChoices()): AgentPodEngine {
  if (asked && choices.some(choice => choice.engine === asked)) return asked;
  if (asked) throw new PodRefused(`${asked === "podman" ? "Podman" : "Docker"} cannot run pods on this computer.`);
  const engine = choices.find(choice => choice.engine === "podman")?.engine ?? choices[0]?.engine;
  if (!engine) throw new PodRefused("Pods need Podman or Docker on a Mac or Linux computer.");
  return engine;
}

const MINUTE = 60_000;

/** Podman on a Mac runs containers in its own Linux machine: created once, started when it is not running. */
async function preparePodmanMachine(binary: string, run: EngineRunner, report: (detail: string) => void): Promise<void> {
  const listed = await run(binary, ["machine", "list", "--format", "json"], MINUTE);
  let machines: Array<{ Running?: boolean }> = [];
  try { machines = JSON.parse(listed.stdout) as typeof machines; } catch { /* treated as none */ }
  if (!machines.length) {
    report("Creating the Podman machine. The first time takes a few minutes.");
    const init = await run(binary, ["machine", "init", "--now"], 30 * MINUTE);
    if (!init.ok) throw new PodRefused(`Podman could not create its machine: ${lastLine(init)}`);
  } else if (!machines.some(machine => machine.Running)) {
    report("Starting the Podman machine.");
    const start = await run(binary, ["machine", "start"], 10 * MINUTE);
    if (!start.ok && !/already running/i.test(start.stderr)) throw new PodRefused(`Podman could not start its machine: ${lastLine(start)}`);
  }
}

async function dockerRunning(binary: string, run: EngineRunner): Promise<boolean> {
  return (await run(binary, ["info", "--format", "{{.ServerVersion}}"], 20_000)).ok;
}

/**
 * Makes `engine` ready to run containers and answers its command: installs Podman through Homebrew when it is
 * missing, creates or starts the Podman machine on a Mac, and opens Docker Desktop when Docker is not running.
 */
export async function prepareEngine(engine: AgentPodEngine, report: (detail: string) => void,
  run: EngineRunner = runCommand, platform = process.platform): Promise<string> {
  let binary = engineBinary(engine);
  if (!binary && engine === "podman" && platform === "darwin") {
    const brew = executableOnPath("brew", process.env, EXTRA_PATHS);
    if (!brew) throw new PodRefused("Install Podman or Docker on this computer to run pods.");
    report("Installing Podman with Homebrew.");
    const installed = await run(brew, ["install", "podman"], 20 * MINUTE);
    if (!installed.ok) throw new PodRefused(`Homebrew could not install Podman: ${lastLine(installed)}`);
    binary = engineBinary(engine);
  }
  if (!binary) throw new PodRefused(`${engine === "podman" ? "Podman" : "Docker"} is not installed on this computer.`);
  if (engine === "podman" && platform !== "linux") await preparePodmanMachine(binary, run, report);
  if (engine === "docker" && !await dockerRunning(binary, run)) {
    if (platform !== "darwin") throw new PodRefused("Start Docker on this computer, then try again.");
    report("Opening Docker Desktop.");
    await run("open", ["-a", "Docker"], 20_000);
    for (let waited = 0; waited < 3 * MINUTE; waited += 5_000) {
      if (await dockerRunning(binary, run)) return binary;
      await new Promise(done => setTimeout(done, 5_000));
    }
    throw new PodRefused("Docker Desktop did not start within three minutes. Start it, then try again.");
  }
  return binary;
}

/** The last line an engine wrote, for a refusal: its own words, bounded. */
export function lastLine(result: EngineResult): string {
  const lines = `${result.stderr}\n${result.stdout}`.split("\n").map(line => line.trim()).filter(Boolean);
  return (lines.at(-1) ?? "no reason given").slice(0, 300);
}
