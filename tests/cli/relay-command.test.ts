import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

function granttap(args: string[], root: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, ["bin/granttap-mcp.mjs", ...args], {
      env: { ...process.env, GRANTTAP_CONFIG_DIR: root, GRANTTAP_SKIP_HOOKS: "1", GRANTTAP_LOCAL: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (value: string) => { stdout += value; });
    child.stderr.setEncoding("utf8").on("data", (value: string) => { stderr += value; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("granttap relay shows, changes and restores the relay", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-relay-command-"));
  const server = createServer((request, response) => {
    response.statusCode = request.url === "/health" ? 200 : 404;
    response.end(JSON.stringify({ ok: request.url === "/health" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert(address && typeof address === "object");
  const own = `ws://127.0.0.1:${address.port}`;

  const [shown, help, wrong, dead] = await Promise.all([
    granttap(["relay"], root), granttap(["relay", "--help"], root), granttap(["relay", "set"], root),
    granttap(["relay", "set", "ws://127.0.0.1:9"], root),
  ]);
  assert.match(shown.stdout, /wss:\/\/relay\.granttap\.com \(GrantTap's relay\)/);
  assert.match(shown.stdout, /up to 2 devices and 2 computers per account[\s\S]*granttap relay set wss:\/\/relay\.example\.com/);
  assert.match(help.stdout, /Usage: granttap relay/);
  assert.equal(wrong.code, 1);
  assert.equal(dead.code, 1);
  assert.match(dead.stderr, /was not changed: No GrantTap relay answered/);

  const changed = await granttap(["relay", "set", own], root);
  assert.equal(changed.code, 0, changed.stderr);
  assert.ok(changed.stdout.includes(`${own} (your own relay)`));
  assert.doesNotMatch((await granttap(["relay"], root)).stdout, /2 computers per account/);
  assert.match(changed.stdout, /A phone cannot reach this address/);
  assert.match(changed.stdout, /no Apple push key/);
  assert.match(changed.stdout, /granttap phone add/);
  assert.match((await granttap(["relay", "set", own], root)).stdout, /Nothing changed/);
  assert.match((await granttap(["relay", "default"], root)).stdout, /relay\.granttap\.com \(GrantTap's relay\)/);
});
