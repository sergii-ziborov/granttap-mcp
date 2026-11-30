import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = join(import.meta.dirname, "../..");
const launcher = join(root, "bin/granttap-mcp.mjs");
// The relay accepts the sealed phone half; the account service and Engine downloads answer 404. Nothing leaves the process.
const offline = `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url,init)=>new Response(null,"
  + "{status:init?.method==='PUT'&&String(url).includes('/pair/')?201:404});")}`;

test("setup installs the background helper once the QR has written the pairing", {
  skip: process.platform === "win32" ? "Windows has no test switch for Task Scheduler" : false,
}, t => {
  // The managed installation refuses linked ancestors, and macOS links /var to /private/var.
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "granttap-setup-pairing-")));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const path of ["home", "config", "cursor", "claude", "codex", "agents"]) mkdirSync(join(directory, path));
  const env: NodeJS.ProcessEnv = { ...process.env,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, offline].filter(Boolean).join(" "),
    HOME: join(directory, "home"), GRANTTAP_CONFIG_DIR: join(directory, "config"),
    NODVOX_CONFIG_DIR: join(directory, "legacy-config"), GRANTTAP_CURSOR_DIR: join(directory, "cursor"),
    GRANTTAP_CURSOR_MCP_CONFIG: join(directory, "cursor", "mcp.json"), GRANTTAP_CLAUDE_DIR: join(directory, "claude"),
    GRANTTAP_CODEX_DIR: join(directory, "codex"), GRANTTAP_CODEX_BIN: join(directory, "missing-codex"),
    GRANTTAP_LAUNCH_AGENTS_DIR: join(directory, "agents"), GRANTTAP_PINNED_MONITOR_BIN: join(directory, "missing-monitor"),
    GRANTTAP_PINNED_MONITOR_ROOT: join(directory, "missing-root"), GRANTTAP_MONITOR_CWD: join(directory, "workspace"),
    GRANTTAP_NODE: process.execPath, GRANTTAP_SKIP_LAUNCHCTL: "1", GRANTTAP_SETUP_PAIRING: "1",
    GRANTTAP_TEST_RELAY_URL: "ws://127.0.0.1:9" };
  for (const key of ["GRANTTAP_SKIP_PAIRING", "CLAUDE_CODE_SESSION_ID", "GRANTTAP_DELIVERY"]) delete env[key];

  const setup = spawnSync(process.execPath, [launcher, "setup"], { cwd: root, env, encoding: "utf8", timeout: 60_000 });
  assert.equal(setup.status, 0, setup.stderr);
  assert.match(setup.stdout, /Scan this one-time QR/);
  assert.match(setup.stdout, /Phone pairing\s+Ready/);
  assert.match(setup.stdout, /Background helper\s+Ready/);
  const helper = process.platform === "darwin"
    ? join(directory, "agents", "com.granttap.monitor.plist")
    : join(directory, "home", ".config", "systemd", "user", "granttap-monitor.service");
  // A helper written before the pairing starts with nothing to run, and setup's QR never restarts it.
  assert.ok(statSync(helper).mtimeMs >= statSync(join(directory, "config", "machine.json")).mtimeMs,
    "the helper is written after the pairing it runs");
});
