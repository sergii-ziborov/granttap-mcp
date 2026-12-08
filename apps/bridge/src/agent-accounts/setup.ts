import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writePrivateFile } from "../config/access/write-private";
import { installClaudeHook } from "../install/hooks";
import type { InstallResult } from "../install/inspect";

const runtimeRoot = fileURLToPath(new URL("../../../../", import.meta.url));

/**
 * The GrantTap MCP server as a Claude Code user server: this runtime's launcher, started with plain `node`
 * like the hooks beside it, so it follows the runtime's updates as they do.
 */
export function grantTapMcpServer(root = runtimeRoot): { type: "stdio"; command: string; args: string[] } {
  return { type: "stdio", command: "node", args: [join(root, "bin", "granttap-mcp.mjs"), "mcp"] };
}

/**
 * Registers the GrantTap MCP server in the account's own user config, `<folder>/.claude.json`, which Claude
 * Code reads with `CLAUDE_CONFIG_DIR`. Every other key, and a `granttap` server already there, is kept.
 */
export function registerGrantTapMcp(folder: string): InstallResult {
  const path = join(folder, ".claude.json");
  let config: Record<string, unknown> = {};
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      config = parsed as Record<string, unknown>;
    } catch {
      return { status: "manual", detail: `${path} is not a JSON object; the GrantTap MCP server was not added.` };
    }
  }
  const servers = config.mcpServers ?? {};
  if (typeof servers !== "object" || Array.isArray(servers)) {
    return { status: "manual", detail: `${path} has a non-object mcpServers; the GrantTap MCP server was not added.` };
  }
  if ((servers as Record<string, unknown>).granttap != null) return { status: "already", detail: path };
  config.mcpServers = { ...servers, granttap: grantTapMcpServer() };
  writePrivateFile(path, JSON.stringify(config, null, 2) + "\n");
  return { status: "installed", detail: path };
}

/**
 * What GrantTap installs for the default Claude Code config, installed into an account's folder: the approval
 * and prompt hooks in its `settings.json`, and the GrantTap MCP server. Nothing here signs in.
 */
export function installAccountIntegrations(folder: string): { hooks: InstallResult; mcp: InstallResult } {
  return { hooks: installClaudeHook({ dir: folder, statusLine: false }), mcp: registerGrantTapMcp(folder) };
}
