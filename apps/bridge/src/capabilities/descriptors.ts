import { createHash } from "node:crypto";
import { execFileTool, spawnToolSync } from "../tools/launch";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { SessionInfo } from "../../../../packages/protocol/schema";
import { resolveCodexBinary } from "../providers/codex-bin";
import type { CodexMcpRow, McpDescriptor, McpTransportConfig } from "./types";

let codexCache: { at: number; rows: CodexMcpRow[] } | undefined;
const CACHE_MS = 30_000;

/** Stable identity of one native MCP configuration, including its transport. */
export function mcpConfigDigest(config: unknown): string | undefined {
  if (!config || typeof config !== "object" || Array.isArray(config)) return undefined;
  return createHash("sha256").update(JSON.stringify(canonical(config))).digest("hex");
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

export function descriptorsForSession(session: SessionInfo): McpDescriptor[] {
  return descriptorsForProvider(session.agent, session.cwd);
}

export function descriptorsForProvider(provider: string, cwd: string | undefined): McpDescriptor[] {
  if (provider === "codex") return codexMcpDescriptors();
  if (provider === "claude") return claudeMcpDescriptors(cwd);
  if (provider === "cursor") return cursorMcpDescriptors(cwd);
  return [];
}

export function ancestors(cwd: string): string[] {
  const out: string[] = [];
  let current = resolve(cwd);
  for (;;) {
    out.push(current);
    if (existsSync(join(current, ".git"))) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return out;
}

function codexMcpDescriptors(): McpDescriptor[] {
  return codexMcpRows()
    .filter((row) => typeof row.name === "string")
    .map((row) => ({
      name: String(row.name),
      configuredEnabled: row.enabled !== false,
      authStatus: typeof row.auth_status === "string" ? row.auth_status : undefined,
      transport: row.transport && typeof row.transport === "object"
        ? row.transport as McpTransportConfig
        : undefined,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

let codexRefresh: Promise<void> | undefined;

/** Warm native configuration asynchronously before a catalog consumes the synchronous projection. */
export function refreshCodexMcpDescriptors(): Promise<void> {
  if (codexCache && Date.now() - codexCache.at < CACHE_MS) return Promise.resolve();
  if (codexRefresh) return codexRefresh;
  codexRefresh = new Promise<void>(resolve => {
    const finish = (error: Error | null, output = '') => {
      let rows = codexCache?.rows ?? [];
      if (!error) {
        try { const parsed = JSON.parse(output); if (Array.isArray(parsed)) rows = parsed; } catch { /* Keep last known rows. */ }
      }
      codexCache = { at: Date.now(), rows };
      resolve();
    };
    try { execFileTool(resolveCodexBinary(), ['mcp', 'list', '--json'],
      { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, finish); }
    catch { finish(new Error('Native configuration is unavailable.')); }
  }).finally(() => { codexRefresh = undefined; });
  return codexRefresh;
}

function codexMcpRows(): CodexMcpRow[] {
  if (codexCache && Date.now() - codexCache.at < CACHE_MS) return codexCache.rows;
  try {
    const command = resolveCodexBinary();
    const run = spawnToolSync(command, ["mcp", "list", "--json"], {
      encoding: "utf8",
      timeout: 15_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (run.error || run.status !== 0) throw run.error ?? Error("codex mcp list failed");
    const output = run.stdout;
    const parsed = JSON.parse(output);
    const rows = Array.isArray(parsed) ? parsed as CodexMcpRow[] : [];
    codexCache = { at: Date.now(), rows };
    return rows;
  } catch {
    const rows = codexCache?.rows ?? [];
    // One failed CLI call must not block again for every row in this catalog.
    codexCache = { at: Date.now(), rows };
    return rows;
  }
}

function claudeMcpDescriptors(cwd: string | undefined): McpDescriptor[] {
  const config = jsonFile(join(homedir(), ".claude.json"));
  const configs = new Map<string, McpTransportConfig>();
  appendConfiguredServers(config.mcpServers, configs);
  if (cwd) {
    for (const dir of ancestors(cwd)) {
      appendConfiguredServers(jsonFile(join(dir, ".mcp.json")).mcpServers, configs);
    }
  }
  return [...configs.entries()]
    .map(([name, transport]) => ({ name, configuredEnabled: true, transport }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function cursorMcpDescriptors(cwd: string | undefined): McpDescriptor[] {
  const cursorDir = process.env.GRANTTAP_CURSOR_DIR ?? join(homedir(), ".cursor");
  const configs = new Map<string, McpTransportConfig>();
  appendConfiguredServers(jsonFile(join(cursorDir, "mcp.json")).mcpServers, configs);
  if (cwd) {
    for (const dir of ancestors(cwd)) {
      appendConfiguredServers(jsonFile(join(dir, ".cursor", "mcp.json")).mcpServers, configs);
      appendConfiguredServers(jsonFile(join(dir, ".mcp.json")).mcpServers, configs);
    }
  }
  return [...configs.entries()]
    .map(([name, transport]) => ({ name, configuredEnabled: true, transport }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function appendConfiguredServers(value: unknown, configs: Map<string, McpTransportConfig>): void {
  if (!value || typeof value !== "object") return;
  for (const [name, transport] of Object.entries(value)) {
    if (transport && typeof transport === "object") {
      configs.set(name, transport as McpTransportConfig);
    }
  }
}

const configFiles = new Map<string, { version: string; value: Record<string, unknown> }>();

/** One reading per version of a configuration file: every chat of a catalog asks for the same few, one of them large. */
function jsonFile(path: string): Record<string, unknown> {
  try {
    const { ino, size, mtimeNs, ctimeNs } = statSync(path, { bigint: true });
    const version = `${ino}:${size}:${mtimeNs}:${ctimeNs}`, known = configFiles.get(path);
    if (known?.version === version) return known.value;
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    const value = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
    // Only the servers are read here; the rest of a large settings file is not kept in memory.
    const kept = { mcpServers: value.mcpServers };
    if (configFiles.size >= 128) configFiles.delete(configFiles.keys().next().value!);
    configFiles.set(path, { version, value: kept });
    return kept;
  } catch {
    configFiles.delete(path);
    return {};
  }
}
