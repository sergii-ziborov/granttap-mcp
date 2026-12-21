import { readFileSync } from "node:fs";
import { isAbsolute, join, win32 } from "node:path";
import { writePrivateFile } from "../access/write-private";
import type {
  AgentAccess,
  CodingAgent,
  ProviderRuntimeSettings,
} from "../../../../../packages/protocol/schema";
import {
  classifyAction,
  isAutoAcceptLevel,
  resolveAutoAcceptLevel,
  shouldAutoAllow,
  type AutoAcceptLevel,
} from "../../policy";
import { readStoreState } from "../../mesh/store/state";
import {
  parseCortexByProject,
  type CortexProjectConfig,
} from "../../cortex/config";
import { configDir, runtimeConfigPath } from "./paths";
import { taskAutomationLevel, taskAutomationProject } from "../../task-automation";
import { governedRevision } from "../../policy/governed-projects";

export type RuntimeConfig = {
  enabled: boolean;
  excludedSessions: string[];
  sessionAccess: Record<string, AgentAccess>;
  autoAcceptDefault: AutoAcceptLevel;
  autoAcceptBySession: Record<string, AutoAcceptLevel>;
  autoAcceptByProject: Record<string, AutoAcceptLevel>;
  autoAcceptPaused: boolean;
  sessionMcpDisabled: Record<string, string[]>;
  sessionSkillsDisabled: Record<string, string[]>;
  sessionShellDisabled: string[];
  /** Chats held from the phone: every tool call is refused until resumed. */
  pausedSessions: string[];
  providerSettings: ProviderRuntimeSettings & { antigravity?: boolean; kimi?: boolean };
  meshEnabled: boolean;
  /** Off by default: compile a bounded Mesh packet for the calling Task. */
  contextCompilerEnabled: boolean;
  /** Optional Cortex Loom library path, configured independently per Project. */
  cortexByProject: Record<string, CortexProjectConfig>;
  /** Absolute path to the separately distributed GrantTap Engine binary. */
  enginePath: string | null;
  /** Expected SHA-256 of that binary, in lowercase hex. */
  engineSha256: string | null;
};

const DEFAULT_RUNTIME: RuntimeConfig = {
  enabled: true,
  excludedSessions: [],
  sessionAccess: {},
  autoAcceptDefault: "except_push",
  autoAcceptBySession: {},
  autoAcceptByProject: {},
  autoAcceptPaused: false,
  sessionMcpDisabled: {},
  sessionSkillsDisabled: {},
  sessionShellDisabled: [],
  pausedSessions: [],
  providerSettings: { claude: true, codex: true, cursor: true, grok: true },
  meshEnabled: true,
  contextCompilerEnabled: false,
  cortexByProject: {},
  enginePath: null,
  engineSha256: null,
};

function parseProviderSettings(raw: unknown): RuntimeConfig["providerSettings"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_RUNTIME.providerSettings };
  }
  const value = raw as Record<string, unknown>;
  return {
    claude: value.claude !== false,
    codex: value.codex !== false,
    cursor: value.cursor !== false,
    grok: value.grok !== false,
    ...(typeof value.antigravity === "boolean" ? { antigravity: value.antigravity } : {}),
    ...(typeof value.kimi === "boolean" ? { kimi: value.kimi } : {}),
  };
}

export function boundedIdentifier(raw: unknown, maxLength: number): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  return value && value.length <= maxLength ? value : null;
}

export function capabilitySessionId(raw: unknown): string | null {
  return boundedIdentifier(raw, 256);
}

export function capabilityName(raw: unknown): string | null {
  return boundedIdentifier(raw, 160);
}

function parseByLevel(
  raw: unknown,
  maxKeyLength: number,
): Record<string, AutoAcceptLevel> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, AutoAcceptLevel> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const id = boundedIdentifier(key, maxKeyLength);
    if (id && isAutoAcceptLevel(value)) out[id] = value;
  }
  return out;
}

function parseDisabledCapabilities(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, string[]> = {};
  for (const [rawSessionId, names] of Object.entries(raw as Record<string, unknown>)) {
    const sessionId = capabilitySessionId(rawSessionId);
    if (!sessionId || !Array.isArray(names)) continue;
    const clean = [...new Set(
      names.map(capabilityName).filter((name): name is string => name != null),
    )];
    if (clean.length > 0) result[sessionId] = clean;
  }
  return result;
}

function parseSessionList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set<string>(
    (raw as unknown[])
      .map(capabilitySessionId)
      .filter((sessionId): sessionId is string => sessionId != null),
  )];
}

/** Only an absolute path can be verified, so a relative one is not kept. */
function parseEnginePath(raw: unknown): string | null {
  return typeof raw === "string" && raw.length <= 1024 && !/^[/\\]{2}/.test(raw)
    && (isAbsolute(raw) || win32.isAbsolute(raw)) ? raw : null;
}

function parseEngineChecksum(raw: unknown): string | null {
  return typeof raw === "string" && /^[a-f\d]{64}$/i.test(raw) ? raw.toLowerCase() : null;
}

/** A declaration is usable only when both halves survived parsing. */
export function verifiableEngine(
  config: Pick<RuntimeConfig, "enginePath" | "engineSha256">,
): { path: string; sha256: string } | null {
  const path = parseEnginePath(config.enginePath);
  const sha256 = parseEngineChecksum(config.engineSha256);
  return path && sha256 ? { path, sha256 } : null;
}

/**
 * Marks the defaults returned when the settings file exists but could not be read (an I/O error, not a missing
 * or malformed file). Saving them would reset every chat's approval rule, so `saveRuntimeConfig` refuses.
 */
const UNREADABLE = Symbol("unreadable runtime config");

export function loadRuntimeConfig(): RuntimeConfig {
  try {
    const raw = JSON.parse(readFileSync(runtimeConfigPath(), "utf8"));
    const sessionAccess = Object.fromEntries(
      Object.entries(raw.sessionAccess ?? {}).filter((entry): entry is [string, AgentAccess] =>
        ["read-only", "workspace", "full"].includes(String(entry[1])),
      ),
    );
    return {
      enabled: raw.enabled !== false,
      excludedSessions: Array.isArray(raw.excludedSessions) ? raw.excludedSessions.map(String) : [],
      sessionAccess,
      autoAcceptDefault: isAutoAcceptLevel(raw.autoAcceptDefault)
        ? raw.autoAcceptDefault
        : DEFAULT_RUNTIME.autoAcceptDefault,
      autoAcceptBySession: parseByLevel(raw.autoAcceptBySession, 256),
      autoAcceptByProject: parseByLevel(raw.autoAcceptByProject, 128),
      autoAcceptPaused: raw.autoAcceptPaused === true,
      sessionMcpDisabled: parseDisabledCapabilities(raw.sessionMcpDisabled),
      sessionSkillsDisabled: parseDisabledCapabilities(raw.sessionSkillsDisabled),
      sessionShellDisabled: parseSessionList(raw.sessionShellDisabled),
      pausedSessions: parseSessionList(raw.pausedSessions),
      providerSettings: parseProviderSettings(raw.providerSettings),
      meshEnabled: raw.meshEnabled !== false,
      contextCompilerEnabled: raw.contextCompilerEnabled === true,
      cortexByProject: parseCortexByProject(raw.cortexByProject),
      enginePath: parseEnginePath(raw.enginePath),
      engineSha256: parseEngineChecksum(raw.engineSha256),
    };
  } catch (error) {
    const defaults: RuntimeConfig = {
      ...DEFAULT_RUNTIME,
      sessionAccess: {},
      autoAcceptBySession: {},
      autoAcceptByProject: {},
      sessionMcpDisabled: {},
      sessionSkillsDisabled: {},
      sessionShellDisabled: [],
      pausedSessions: [],
      providerSettings: { ...DEFAULT_RUNTIME.providerSettings },
      meshEnabled: true,
      contextCompilerEnabled: false,
      cortexByProject: {},
    };
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code && code !== "ENOENT") Object.defineProperty(defaults, UNREADABLE, { value: true });
    return defaults;
  }
}

export function isProviderEnabled(provider: CodingAgent): boolean {
  return loadRuntimeConfig().providerSettings[provider] !== false;
}

export function isMeshEnabled(): boolean {
  return loadRuntimeConfig().meshEnabled;
}

export function isContextCompilerEnabled(): boolean {
  const flag = process.env.GRANTTAP_CONTEXT_COMPILER?.trim().toLowerCase();
  if (flag === "1" || flag === "true") return true;
  if (flag === "0" || flag === "false") return false;
  return loadRuntimeConfig().contextCompilerEnabled;
}

export function saveRuntimeConfig(cfg: Partial<RuntimeConfig>): void {
  const current = loadRuntimeConfig();
  if (UNREADABLE in current || UNREADABLE in cfg) {
    throw new Error("GrantTap could not read its settings file, so this change was not saved over it");
  }
  const merged: RuntimeConfig = { ...current, ...cfg };
  writePrivateFile(runtimeConfigPath(), JSON.stringify(merged, null, 2) + "\n");
}

export function projectIdForSession(sessionId: string | null | undefined): string | null | undefined {
  if (!sessionId) return undefined;
  try {
    const loaded = readStoreState(join(configDir(), "project-mesh.json"));
    if (loaded.status !== "ok" && loaded.status !== "missing") return null;
    const state = loaded.state;
    const executions = state.executions.filter((item) => item.sessionId === sessionId);
    if (executions.length === 0) return undefined;
    const routes = executions.map((execution) => {
      const matches = state.tasks.filter((item) => item.taskId === execution.taskId);
      const projectId = matches.length === 1 ? matches[0]!.projectId : undefined;
      return projectId ? JSON.stringify([
        projectId, execution.provider, execution.computerId, execution.workspace, execution.sessionId,
      ]) : null;
    });
    if (routes.some((route) => route == null) || new Set(routes).size !== 1) return null;
    return state.tasks.find((item) => item.taskId === executions[0]!.taskId)?.projectId ?? null;
  } catch {
    return null;
  }
}

export function autoAcceptLevelFor(sessionId: string | null | undefined,
  observedProjectId?: string): AutoAcceptLevel {
  const cfg = loadRuntimeConfig();
  const mappedProject = projectIdForSession(sessionId);
  if (mappedProject === null || (observedProjectId && mappedProject && observedProjectId !== mappedProject)) return "ask";
  const projectId = observedProjectId ?? mappedProject ?? taskAutomationProject(sessionId);
  if (!cfg.autoAcceptPaused && projectId) {
    const grant = taskAutomationLevel(sessionId ?? undefined, projectId, governedRevision(projectId) ?? 0);
    if (grant) return grant;
  }
  return resolveAutoAcceptLevel({
    paused: cfg.autoAcceptPaused,
    // A Mesh execution without an explicit Project level must fail closed.
    // The machine default belongs only to standalone sessions.
    defaultLevel: projectId ? "ask" : cfg.autoAcceptDefault,
    bySession: cfg.autoAcceptBySession,
    byProject: cfg.autoAcceptByProject,
    sessionId: sessionId ?? undefined,
    projectId,
  });
}

export function shouldAutoAcceptTool(
  sessionId: string | null | undefined,
  tool: string,
  command: string | null | undefined,
  observedProjectId?: string,
): boolean {
  const level = autoAcceptLevelFor(sessionId, observedProjectId);
  return shouldAutoAllow(level, classifyAction(tool, command ?? undefined));
}

export function isGatingSkipped(sessionId: string | null | undefined): boolean {
  const cfg = loadRuntimeConfig();
  if (!cfg.enabled) return true;
  return sessionId != null && cfg.excludedSessions.includes(sessionId);
}
