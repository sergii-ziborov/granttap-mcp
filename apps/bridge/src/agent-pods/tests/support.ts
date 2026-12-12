import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { accountSandbox, useEnvironment, type AccountSandbox } from "../../agent-accounts/tests/support";
import { resetPodLifecycle } from "../lifecycle";

export type PodSandbox = AccountSandbox & { engines: string; project: string; calls: () => string[] };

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
  writeFileSync(join(engines, "podman"), `#!/bin/sh
printf '%s\\n' "$*" >> "${log}"
case "$1 $2" in
  "machine list") echo '[{"Running":true}]' ;;
  "container inspect") if [ -f "${engines}/created" ]; then cat "${engines}/created"; else echo "Error: no such container" >&2; exit 125; fi ;;
  "run --detach") echo true > "${engines}/created" ;;
  "rm --force") rm -f "${engines}/created" ;;
esac
exit 0
`);
  chmodSync(join(engines, "podman"), 0o755);
  useEnvironment(t, { GRANTTAP_POD_ENGINE_DIR: engines });
  resetPodLifecycle();
  t.after(resetPodLifecycle);
  return { ...sandbox, engines, project,
    calls: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [] };
}

export const until = async (done: () => boolean, ms = 10_000): Promise<void> => {
  for (const started = Date.now(); !done(); await new Promise(resolve => setTimeout(resolve, 20))) {
    if (Date.now() - started > ms) throw new Error("timed out");
  }
};
