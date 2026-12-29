import { readFileSync } from "node:fs";
import { join } from "node:path";

/** How a plugin's row is named: one plugin alone can hold eighty Skills, so it is one row. */
export const PLUGIN_ROW = " (plugin)";
export type ClaudePlugin = { key: string; name: string; installPath: string; version?: string };

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

/** Claude Code's installed user plugins that settings do not turn off. */
export function enabledClaudePlugins(home: string): ClaudePlugin[] {
  const installed = readJson(join(home, ".claude", "plugins", "installed_plugins.json"))?.plugins;
  if (!installed || typeof installed !== "object") return [];
  const enabled = readJson(join(home, ".claude", "settings.json"))?.enabledPlugins as Record<string, unknown> | undefined;
  const plugins: ClaudePlugin[] = [];
  for (const [key, entries] of Object.entries(installed as Record<string, unknown>)) {
    if (enabled && enabled[key] === false) continue;
    const entry = (Array.isArray(entries) ? entries : []).find(item => item && typeof item === "object"
      && (item as { scope?: unknown }).scope === "user") as { installPath?: unknown; version?: unknown } | undefined;
    if (!entry || typeof entry.installPath !== "string") continue;
    plugins.push({ key, name: key.split("@")[0]!.slice(0, 120), installPath: entry.installPath,
      ...(typeof entry.version === "string" && entry.version.trim() ? { version: entry.version.trim().slice(0, 64) } : {}) });
  }
  return plugins;
}

/** The plugin a row stands for, as Claude Code's settings name it. */
export function claudePluginKey(home: string, row: string): string | undefined {
  return enabledClaudePlugins(home).find(plugin => plugin.name + PLUGIN_ROW === row)?.key;
}
