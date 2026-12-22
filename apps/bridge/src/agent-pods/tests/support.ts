import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { accountSandbox, useEnvironment, type AccountSandbox } from "../../agent-accounts/tests/support";
import { resetPodLifecycle } from "../lifecycle";

export type PodSandbox = AccountSandbox & { engines: string; project: string; calls: () => string[];
  /** Puts a stand-in for the agent at `path` inside the pod: `exec --interactive` runs it on this computer. */
  inPod: (path: string, source: string) => void };

/**
 * `podman exec --interactive [--workdir W] [--env N[=V]]… <container> sh -c <pid script> granttap <binary> <args>`:
 * runs the stand-in registered for `<binary>` with those settings, its stdin and exit code passed through; a
 * binary without one answers nothing and exits 0.
 */
const POD_EXEC = `const fs = require("node:fs"), path = require("node:path"), { spawn } = require("node:child_process");
const args = process.argv.slice(2), env = { ...process.env };
let index = 2, cwd;
while (args[index]?.startsWith("--")) {
  const [flag, value] = [args[index], args[index + 1]];
  index += 2;
  if (flag === "--workdir") cwd = value;
  else if (flag === "--env" && value.includes("=")) env[value.slice(0, value.indexOf("="))] = value.slice(value.indexOf("=") + 1);
}
const binaries = path.join(__dirname, "binaries.json");
const target = (fs.existsSync(binaries) ? JSON.parse(fs.readFileSync(binaries, "utf8")) : {})[args[index + 5]];
if (!target) process.exit(0);
spawn(target, args.slice(index + 6), { cwd, env, stdio: "inherit" }).on("exit", code => process.exit(code ?? 1));
`;

/**
 * An account sandbox with a stand-in `podman` that records its arguments: Podman's machine runs, a container
 * exists once `run` made it. No real engine, machine or container is ever touched.
 */
export function podSandbox(t: TestContext): PodSandbox {
  const sandbox = accountSandbox(t);
  const engines = join(sandbox.home, "engines"), project = join(sandbox.home, "project");
  mkdirSync(engines, { recursive: true });
  mkdirSync(project, { recursive: true });
  const log = join(engines, "calls.log");
  writeFileSync(join(engines, "pod-exec.cjs"), POD_EXEC);
  writeFileSync(join(engines, "podman"), `#!/bin/sh
printf '%s\\n' "$*" >> "${log}"
case "$1 $2" in
  "machine list") echo '[{"Running":true}]' ;;
  "container inspect") if [ -f "${engines}/created" ]; then cat "${engines}/created"; else echo "Error: no such container" >&2; exit 125; fi ;;
  "run --detach") echo true > "${engines}/created" ;;
  "rm --force") rm -f "${engines}/created" ;;
  "exec --interactive") exec "${process.execPath}" "${engines}/pod-exec.cjs" "$@" ;;
esac
exit 0
`);
  chmodSync(join(engines, "podman"), 0o755);
  useEnvironment(t, { GRANTTAP_POD_ENGINE_DIR: engines });
  resetPodLifecycle();
  t.after(resetPodLifecycle);
  const inPod = (path: string, source: string) => {
    const file = join(engines, `agent-${path.split("/").at(-1)}.cjs`), map = join(engines, "binaries.json");
    writeFileSync(file, `#!${process.execPath}\n${source}`);
    chmodSync(file, 0o755);
    writeFileSync(map, JSON.stringify({ ...existsSync(map) ? JSON.parse(readFileSync(map, "utf8")) : {}, [path]: file }));
  };
  return { ...sandbox, engines, project, inPod,
    calls: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [] };
}

export const until = async (done: () => boolean, ms = 10_000): Promise<void> => {
  for (const started = Date.now(); !done(); await new Promise(resolve => setTimeout(resolve, 20))) {
    if (Date.now() - started > ms) throw new Error("timed out");
  }
};
