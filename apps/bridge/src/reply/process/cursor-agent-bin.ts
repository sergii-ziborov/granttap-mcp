import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { executableOnPath } from "../../providers/claude-bin";

/**
 * Cursor Agent CLI is often installed under Cursor's Application Support tree
 * without a PATH entry. Resolve an absolute executable for messaging resume.
 */
export function resolveCursorAgentBin(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configured = env.GRANTTAP_CURSOR_AGENT_BIN?.trim();
  if (configured) return configured;
  for (const candidate of knownCursorAgentPaths()) {
    if (existsSync(candidate)) return candidate;
  }
  // Its Windows installer keeps it in `%LOCALAPPDATA%\cursor-agent`, first on the user's PATH.
  const local = env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
  return executableOnPath("cursor-agent", env, process.platform === "win32" ? [join(local, "cursor-agent")] : [])
    ?? "cursor-agent";
}

function knownCursorAgentPaths(): string[] {
  const home = homedir();
  const worker = join(
    home,
    "Library/Application Support/Cursor/User/globalStorage",
    "anysphere.cursor-agent-worker/agent-cli",
  );
  const versionsRoot = join(worker, ".local/share/cursor-agent/versions");
  const versioned: string[] = [];
  try {
    for (const name of readdirSync(versionsRoot).sort().reverse()) {
      versioned.push(join(versionsRoot, name, "cursor-agent"));
    }
  } catch {
    // No Cursor Agent versions directory yet.
  }
  return [
    join(home, ".local/bin/cursor-agent"),
    join(worker, ".local/bin/cursor-agent"),
    ...versioned,
  ];
}
