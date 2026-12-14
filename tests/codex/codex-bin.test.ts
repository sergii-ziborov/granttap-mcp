import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { resolveCodexBinary, resolveCodexExecutionBinary } from "../../apps/bridge/src/providers/codex-bin";

test("Codex execution and model reads choose the newest installed stable CLI", { skip: process.platform === "win32" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "granttap-codex-execution-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const applications = join(root, "Applications");
  const standalone = join(root, ".local", "bin", "codex");
  const bundled = join(applications, "ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex");
  for (const path of [standalone, bundled]) await mkdir(dirname(path), { recursive: true });
  await writeFile(standalone, "#!/bin/sh\necho 'codex-cli 0.167.0'\n", { mode: 0o755 });
  await writeFile(bundled, "#!/bin/sh\necho 'codex-cli 0.177.4'\n", { mode: 0o755 });
  const env = { PATH: "/usr/bin:/bin" };
  assert.equal(resolveCodexExecutionBinary(root, env, applications), bundled);
  assert.equal(resolveCodexBinary(root, env, applications), standalone, "maintenance still finds the standalone CLI");
  assert.equal(resolveCodexExecutionBinary(root, { ...env, GRANTTAP_CODEX_BIN: standalone }, applications), standalone);

  await writeFile(standalone, "#!/bin/sh\necho 'codex-cli 0.200.0'\nexit 0\n", { mode: 0o755 });
  assert.equal(resolveCodexExecutionBinary(root, env, applications), standalone);
});

test("background Codex delivery finds the desktop CLI outside launchd PATH", async () => {
  const root = await mkdtemp(join(tmpdir(), "granttap-codex-bin-"));
  const bundled = join(root, "Applications", "ChatGPT.app", "Contents", "Resources", "codex");
  await mkdir(dirname(bundled), { recursive: true });
  await writeFile(bundled, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  assert.equal(resolveCodexBinary(root, { PATH: "/usr/bin:/bin" }, join(root, "Applications")), bundled);
});

test("explicit Codex binary wins over the desktop bundle", async () => {
  const root = await mkdtemp(join(tmpdir(), "granttap-codex-override-"));
  const bundled = join(root, "Applications", "ChatGPT.app", "Contents", "Resources", "codex");
  await mkdir(dirname(bundled), { recursive: true });
  await writeFile(bundled, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  assert.equal(resolveCodexBinary(root, {
    PATH: "/usr/bin:/bin", GRANTTAP_CODEX_BIN: "/custom/codex",
  }, join(root, "Applications")), "/custom/codex");
});

test("a Codex CLI on PATH keeps priority over the desktop bundle", async () => {
  const root = await mkdtemp(join(tmpdir(), "granttap-codex-path-"));
  const onPath = join(root, "bin", "codex");
  const bundled = join(root, "Applications", "ChatGPT.app", "Contents", "Resources", "codex");
  for (const path of [onPath, bundled]) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }

  assert.equal(resolveCodexBinary(root, { PATH: dirname(onPath) }, join(root, "Applications")), onPath);
});

test("the standalone installer copy is used after an update even without a shell PATH", async () => {
  const root = await mkdtemp(join(tmpdir(), 'granttap-codex-native-'));
  const native = join(root, '.local/bin/codex');
  const bundled = join(root, 'Applications/ChatGPT.app/Contents/Resources/codex');
  for (const path of [native, bundled]) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  assert.equal(resolveCodexBinary(root, { PATH: '/usr/bin:/bin' }, join(root, 'Applications')), native);
});
