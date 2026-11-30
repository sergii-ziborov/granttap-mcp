import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installLinuxService, linuxServiceDefinition } from "../index";

test("a Linux service preserves literal paths and installs only the current user's named GrantTap unit", t => {
  const root = mkdtempSync(join(tmpdir(), "granttap-systemd-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "bin")); writeFileSync(join(root, "package.json"), '{"version":"0.8.77"}');
  const node = join(root, "node $literal %host"); const launcher = join(root, "bin", "granttap-mcp.mjs");
  writeFileSync(node, "node"); chmodSync(node, 0o700); writeFileSync(launcher, "launcher");
  const calls: string[][] = [];
  const command = (args: string[]) => { calls.push(args); return { status: args[0] === "is-active" ? 1 : 0 }; };
  const options = { directory: root, command, uid: 1000, configDirectory: root };
  const result = installLinuxService("monitor", node, launcher, options);
  assert.equal(result.status, "installed");
  const contents = readFileSync(join(root, "granttap-monitor.service"), "utf8");
  assert(contents.includes(`ExecStart=:"${node.replaceAll("%", "%%")}" "${launcher}" internal monitor`));
  assert(contents.includes("UMask=0077")); assert(contents.includes("WantedBy=default.target"));
  assert.deepEqual(calls, [["daemon-reload"], ["enable", "granttap-monitor.service"], ["restart", "granttap-monitor.service"]]);
  calls.length = 0;
  const repeated = installLinuxService("monitor", node, launcher, { ...options, command: () => ({ status: 0 }) });
  assert.equal(repeated.status, "already");
  assert.throws(() => linuxServiceDefinition("monitor", node + "\nExecStart=other", launcher, root));
});

test("failed service registration restores the previous owned unit and refuses unrelated units or root installation", t => {
  const root = mkdtempSync(join(tmpdir(), "granttap-systemd-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "bin")); writeFileSync(join(root, "package.json"), '{"version":"0.8.77"}');
  const node = join(root, "node"); const launcher = join(root, "bin", "granttap-mcp.mjs");
  writeFileSync(node, "node"); chmodSync(node, 0o700); writeFileSync(launcher, "launcher");
  const options = { directory: root, command: () => ({ status: 1 }), uid: 1000, configDirectory: root };
  const path = join(root, "granttap-http.service");
  assert.equal(installLinuxService("http", node, launcher, options).status, "manual");
  assert.equal(existsSync(path), false);
  const previous = linuxServiceDefinition("http", node, launcher, root);
  writeFileSync(path, previous);
  assert.equal(installLinuxService("http", node, launcher, { ...options, forceReload: true }).status, "manual");
  assert.equal(readFileSync(path, "utf8"), previous);
  writeFileSync(path, "[Service]\nExecStart=/usr/bin/unrelated\n");
  let commands = 0;
  assert.equal(installLinuxService("http", node, launcher, { ...options, command: () => { commands++; return { status: 0 }; } }).status, "manual");
  assert.equal(commands, 0); assert(readFileSync(path, "utf8").includes("unrelated"));
  assert.equal(installLinuxService("monitor", node, launcher, { ...options, uid: 0 }).status, "manual");
});

test("units name their working directory literally and are always started again, with no start limit", () => {
  const root = "/home/someone/odd 100% dir";
  const launcher = `${root}/lib/node_modules/granttap-mcp/bin/granttap-mcp.mjs`;
  const monitor = linuxServiceDefinition("monitor", "/usr/bin/node", launcher, "/home/someone/config", "0.8.216");
  const http = linuxServiceDefinition("http", "/usr/bin/node", launcher, "/home/someone/config", "0.8.216");
  for (const unit of [monitor, http]) {
    // systemd does not unquote WorkingDirectory=; a quoted path is not absolute and the unit does not load.
    const workingDirectory = /^WorkingDirectory=(.*)$/m.exec(unit)?.[1];
    assert.equal(workingDirectory, `${root.replace("%", "%%")}/lib/node_modules/granttap-mcp`);
    assert.ok(workingDirectory?.startsWith("/"));
    assert.match(unit, /^Restart=always$/m);
    assert.match(unit, /^StartLimitIntervalSec=0$/m);
    assert.doesNotMatch(unit, /StartLimitBurst|Restart=on-failure/);
  }
  assert.match(monitor, /^RestartSec=5$/m);
  assert.match(http, /^RestartSec=30$/m);
  assert.throws(() => linuxServiceDefinition("monitor", "/usr/bin/node", "/home/x /bin/granttap-mcp.mjs", "/home/x"),
    /Invalid character/, "edge whitespace systemd would strip is refused");
});

test("an npx run is told how to install, and the test switch writes the unit without reaching systemd", t => {
  const root = mkdtempSync(join(tmpdir(), "granttap-systemd-"));
  const previous = process.env.GRANTTAP_SKIP_LAUNCHCTL;
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.GRANTTAP_SKIP_LAUNCHCTL; else process.env.GRANTTAP_SKIP_LAUNCHCTL = previous;
  });
  const npx = installLinuxService("monitor", process.execPath, "/home/x/.npm/_npx/1a2b/node_modules/granttap-mcp/bin/granttap-mcp.mjs",
    { directory: root, uid: 1000, configDirectory: root, command: () => assert.fail("no systemctl for an npx run") });
  assert.equal(npx.status, "manual");
  assert.match(npx.detail, /npm install -g granttap-mcp and run granttap setup/);
  mkdirSync(join(root, "bin")); writeFileSync(join(root, "package.json"), '{"version":"0.8.77"}');
  const launcher = join(root, "bin", "granttap-mcp.mjs");
  writeFileSync(launcher, "launcher");
  process.env.GRANTTAP_SKIP_LAUNCHCTL = "1";
  const options = { directory: root, uid: 1000, configDirectory: root };
  assert.equal(installLinuxService("monitor", process.execPath, launcher, options).status, "installed");
  assert.match(readFileSync(join(root, "granttap-monitor.service"), "utf8"), /^Restart=always$/m);
  assert.equal(installLinuxService("monitor", process.execPath, launcher, options).status, "already");
});
