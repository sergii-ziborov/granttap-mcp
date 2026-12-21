import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { kimiAuthentication } from "../account";
import { kimiBinary } from "../binary";
import { kimiEvents, type KimiEvent } from "../events";
import { kimiIndexEntries, newKimiSessionWatcher } from "../session-index";
import { kimiModels } from "../../../provider-model-catalog/kimi-models";
import { allowedLoginURL, loginArguments } from "../../../device-management/provider-command";
import { INSTALLERS } from "../../../tools/installer";
import { updateArgv } from "../../../tools/updater";

const id = "session_6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";

function home(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "granttap-kimi-home-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("Kimi Code's stream gives whole messages, tool names, the session id and errors; nothing else", () => {
  const seen: KimiEvent[] = [];
  const write = kimiEvents(event => seen.push(event));
  write('{"role":"meta","type":"system.version","version":"2.10.2"}\n{"role":"assis');
  write('tant","content":"Reading","tool_calls":[{"type":"function","id":"a","function":{"name":"Bash","arguments":"{}"}},');
  write('{"function":{"name":"bad name;"}}]}\n{"role":"tool","tool_call_id":"a","content":"x"}\nnot json\n');
  write(`{"role":"meta","type":"session.resume_hint","session_id":"${id}"}\n`);
  write('{"role":"meta","type":"session.resume_hint","session_id":"../escape"}\n');
  write('{"type":"error","code":"session_occupied","message":"busy"}\n');
  assert.deepEqual(seen, [
    { kind: "message", text: "Reading", tools: ["Bash", "Tool"] }, { kind: "tool" },
    { kind: "session", sessionId: id }, { kind: "error", code: "session_occupied", message: "busy" },
  ]);
});

test("sign-in status reads the token file's presence, a revoked tombstone, and an unverifiable key", t => {
  const root = home(t);
  const env = { KIMI_CODE_HOME: root };
  assert.equal(kimiAuthentication(env), "signed-out");
  writeFileSync(join(root, "config.toml"), 'default_model = "x"\n[providers.p]\napi_key = "redacted"\n');
  assert.equal(kimiAuthentication(env), "unknown");
  mkdirSync(join(root, "credentials"));
  writeFileSync(join(root, "credentials", "kimi-code.json"), JSON.stringify({ refresh_token: "r", expires_at: 1 }));
  assert.equal(kimiAuthentication(env), "signed-in");
  writeFileSync(join(root, "credentials", "kimi-code.json"), JSON.stringify({ refresh_token: "r", revoked_reason_code: "x" }));
  assert.equal(kimiAuthentication(env), "signed-out");
  writeFileSync(join(root, "credentials", "kimi-code.json"), "{");
  assert.equal(kimiAuthentication(env), "unknown");
});

test("the installer's folder is found without a PATH entry", t => {
  const root = home(t);
  assert.equal(kimiBinary({ PATH: "" }, root), undefined);
  mkdirSync(join(root, ".kimi-code", "bin"), { recursive: true });
  writeFileSync(join(root, ".kimi-code", "bin", "kimi"), "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(kimiBinary({ PATH: "" }, root), join(root, ".kimi-code", "bin", "kimi"));
});

test("a new session counts as the run's own only when it alone appeared for that folder", t => {
  const root = home(t);
  const env = { KIMI_CODE_HOME: root };
  const index = join(root, "session_index.jsonl");
  const line = (sessionId: string, workDir: string) => JSON.stringify({ sessionId, sessionDir: "d", workDir }) + "\n";
  writeFileSync(index, line("session_00000000-0000-4000-8000-000000000000", root));
  const watch = newKimiSessionWatcher(root, env);
  assert.equal(watch(), undefined);
  writeFileSync(index, line("session_00000000-0000-4000-8000-000000000000", root) + line(id, "/elsewhere") + "garbage\n");
  assert.equal(watch(), undefined, "another folder's session is not this run's");
  writeFileSync(index, line(id, root), { flag: "a" });
  assert.equal(watch(), id);
  writeFileSync(index, line("session_11111111-1111-4111-8111-111111111111", root), { flag: "a" });
  assert.equal(watch(), undefined, "two at once cannot be told apart");
  assert.equal(kimiIndexEntries({ KIMI_CODE_HOME: join(root, "missing") }).length, 0);
});

test("models come from aliases and names only; the providers part is never read", () => {
  const output = JSON.stringify({ providers: { p: { apiKey: "secret" } },
    models: { "kimi-code/k3": { displayName: "Kimi K3", supportEfforts: ["low", "max"] }, "bad alias!": {}, plain: null } });
  const rows = kimiModels(output, "mac", 5);
  assert.deepEqual(rows.map(row => [row.modelId, row.label, row.supportedEfforts]),
    [["kimi-code/k3", "Kimi K3", []], ["plain", "plain", []]]);
  assert.ok(!JSON.stringify(rows).includes("secret"));
  assert.deepEqual(kimiModels("not json", "mac", 5), []);
  assert.deepEqual(kimiModels('{"models":[]}', "mac", 5), []);
});

test("install, sign-in and update use Kimi Code's own commands and pages", () => {
  assert.equal(INSTALLERS.kimi.script, "https://code.kimi.com/kimi-code/install.sh");
  assert.deepEqual(loginArguments("kimi"), ["login"]);
  assert.equal(allowedLoginURL("kimi", "https://www.kimi.com/code/authorize_device?user_code=ABCD-1234"),
    "https://www.kimi.com/code/authorize_device?user_code=ABCD-1234");
  assert.equal(allowedLoginURL("kimi", "https://kimi.example.com/device"), undefined);
  assert.deepEqual(updateArgv("kimi", "/u/.kimi-code/bin/kimi", { method: "unknown" }, { PATH: "" }),
    ["/u/.kimi-code/bin/kimi", "upgrade", "-y"]);
  assert.deepEqual(updateArgv("kimi", undefined, { method: "unknown" }, { PATH: "" }), undefined);
});
