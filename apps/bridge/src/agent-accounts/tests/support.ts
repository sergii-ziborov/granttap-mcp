import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { CLAUDE_PROMPT } from "../../../../../tests/support/claude-prompt";

export type AccountSandbox = { home: string; config: string; projects: string };

/**
 * A home folder, a GrantTap config folder and a default Claude projects folder of its own for one test, so
 * no account folder or registry is ever made beside the person's. The environment is put back after it.
 */
export function accountSandbox(t: TestContext): AccountSandbox {
  const root = mkdtempSync(join(tmpdir(), "granttap-agent-accounts-"));
  const sandbox = { home: join(root, "home"), config: join(root, "config"), projects: join(root, "default-projects") };
  for (const folder of Object.values(sandbox)) mkdirSync(folder, { recursive: true });
  useEnvironment(t, { HOME: sandbox.home, USERPROFILE: sandbox.home, GRANTTAP_CONFIG_DIR: sandbox.config,
    GRANTTAP_CLAUDE_PROJECTS_DIR: sandbox.projects, GRANTTAP_CLAUDE_DIR: join(sandbox.home, ".claude"), CLAUDE_CONFIG_DIR: undefined });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return sandbox;
}

/** Sets (or, for `undefined`, clears) these variables for one test. */
export function useEnvironment(t: TestContext, values: Record<string, string | undefined>): void {
  const prior = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  const apply = (next: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  };
  apply(values);
  t.after(() => apply(prior));
}

/** A Claude Code chat transcript with one question and its answer. */
export function writeTranscript(path: string, sessionId: string, at = Date.now() - 60_000): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, [
    { type: "user", sessionId, timestamp: new Date(at).toISOString(), message: { role: "user", content: "Synthetic question" } },
    { type: "assistant", sessionId, timestamp: new Date(at + 1_000).toISOString(),
      message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Synthetic answer" }] } },
  ].map((row) => JSON.stringify(row)).join("\n") + "\n");
}

/**
 * A stand-in `claude`: `auth status --json` reports signed in only when the config folder holds a `signed-in`
 * file; any other call appends its arguments and `CLAUDE_CONFIG_DIR` to `calls.jsonl` and answers as `-p` does.
 */
export function fakeClaude(folder: string): { bin: string; calls: string } {
  const bin = join(folder, "claude.cjs"), calls = join(folder, "calls.jsonl");
  writeFileSync(bin, `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2), dir = process.env.CLAUDE_CONFIG_DIR;
if (args[0] === "auth" && args[1] === "status") {
  process.stdout.write(JSON.stringify({ loggedIn: !!dir && fs.existsSync(path.join(dir, "signed-in")), authMethod: "none" }));
  process.exit(0);
}
${CLAUDE_PROMPT}
if (args.includes("--input-format")) args.push(prompt);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, configDir: dir ?? null }) + "\\n");
const id = args.includes("--session-id") ? args[args.indexOf("--session-id") + 1] : args[args.indexOf("--resume") + 1];
process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done", session_id: id }));
`);
  chmodSync(bin, 0o755);
  return { bin, calls };
}
