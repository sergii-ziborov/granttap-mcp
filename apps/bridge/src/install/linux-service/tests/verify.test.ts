import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { linuxServiceDefinition, linuxServiceName, type LinuxJob } from "../definition";

const launcher = fileURLToPath(new URL("../../../../../../bin/granttap-mcp.mjs", import.meta.url));
const analyzer = process.platform === "linux"
  && spawnSync("systemd-analyze", ["--version"], { stdio: "ignore" }).status === 0;

/** systemd's own parser on one unit file named as setup names it: exit status and everything it said. */
function verify(directory: string, job: LinuxJob, contents: string): { status: number | null; output: string } {
  const path = join(directory, linuxServiceName(job));
  writeFileSync(path, contents);
  const result = spawnSync("systemd-analyze", ["verify", path], { encoding: "utf8", timeout: 30_000 });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

test("systemd loads both generated units, and rejects the quoted working directory they used to have", {
  skip: analyzer ? false : "systemd-analyze is available only on Linux with systemd",
}, t => {
  const directory = mkdtempSync(join(tmpdir(), "granttap-systemd-verify-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const job of ["monitor", "http"] as const) {
    const unit = linuxServiceDefinition(job, process.execPath, launcher, directory, "0.8.216");
    const loaded = verify(directory, job, unit);
    assert.equal(loaded.status, 0, loaded.output);
    assert.doesNotMatch(loaded.output, /granttap-.*(?:not absolute|bad|invalid|unknown)/i, loaded.output);
    const quoted = unit.replace(/^WorkingDirectory=(.*)$/m, 'WorkingDirectory="$1"');
    const refused = verify(directory, job, quoted);
    assert.notEqual(refused.status, 0, "the earlier quoted form is a fatal setting");
    assert.match(refused.output, /WorkingDirectory/);
  }
});
