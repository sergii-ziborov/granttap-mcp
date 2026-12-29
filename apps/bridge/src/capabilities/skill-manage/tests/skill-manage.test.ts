import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SharedSkill, SkillManage, SkillManageResult, type SkillManage as Request } from "../../../../../../packages/protocol/schema";
import { blockedSessionCapability } from "../../../config";
import { readComputerSkills } from "../../computer-skills";
import { manageSkill } from "..";

const body = (name: string, steps = "Steps.") => `---\nname: ${name}\ndescription: What ${name} does.\n---\n${steps}\n`;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "granttap-skill-manage-"));
  const home = join(root, "home"), dir = join(root, "config");
  const write = (agent: string, folder: string, text = body(folder)) => {
    mkdirSync(join(home, agent, "skills", folder), { recursive: true });
    writeFileSync(join(home, agent, "skills", folder, "SKILL.md"), text);
  };
  const at = (agent: string, folder: string) => join(home, agent, "skills", folder);
  const settings = () => JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8")) as Record<string, any>;
  const ask = (action: Request["action"], name: string, more: Partial<Request> = {}) =>
    manageSkill({ action, name, ...more }, { home, dir, now: Date.UTC(2026, 11, 29) });
  const row = (name: string) => readComputerSkills(home, dir).find(skill => skill.name === name);
  mkdirSync(join(home, ".claude"), { recursive: true });
  return { root, home, dir, write, at, settings, ask, row, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("a Skill turned off leaves every agent's folder and comes back whole", () => {
  const f = fixture();
  try {
    for (const agent of [".claude", ".agents", ".codex"]) f.write(agent, "foundry");
    writeFileSync(join(f.at(".agents", "foundry"), "run.sh"), "echo ok\n");
    writeFileSync(join(f.home, ".claude", "settings.json"), JSON.stringify({ model: "opus", skillOverrides: { other: "name-only", foundry: "name-only" } }));
    assert.deepEqual(f.ask("off", "foundry"), { ok: true });
    for (const agent of [".claude", ".agents", ".codex"]) assert.ok(!existsSync(f.at(agent, "foundry")), agent);
    assert.deepEqual(f.settings(), { model: "opus", skillOverrides: { other: "name-only", foundry: "off" } });
    assert.equal(f.row("foundry")?.source, "Claude Code · off · every project");
    assert.equal(f.row("foundry")?.description, "What foundry does.");
    assert.ok(SharedSkill.safeParse(f.row("foundry")).success, "other computers' older versions still take the row");
    assert.deepEqual(f.ask("off", "foundry"), { ok: true }, "asking twice changes nothing");

    assert.deepEqual(f.ask("on", "foundry"), { ok: true });
    assert.equal(readFileSync(join(f.at(".agents", "foundry"), "run.sh"), "utf8"), "echo ok\n");
    for (const agent of [".claude", ".agents", ".codex"]) assert.ok(existsSync(join(f.at(agent, "foundry"), "SKILL.md")), agent);
    assert.equal(f.settings().skillOverrides.foundry, "name-only", "Claude Code's own setting returns");
    assert.equal(f.row("foundry")?.source, "Claude Code · every project");
  } finally { f.done(); }
});

test("a Skill installed again while off keeps the new copy when it is turned on", () => {
  const f = fixture();
  try {
    f.write(".agents", "foundry", body("foundry", "Old."));
    f.ask("off", "foundry");
    f.write(".agents", "foundry", body("foundry", "New."));
    assert.match(f.row("foundry")?.source ?? "", / · off · /, "still off, whoever put it back");
    assert.deepEqual(f.ask("on", "foundry"), { ok: true });
    assert.match(readFileSync(join(f.at(".agents", "foundry"), "SKILL.md"), "utf8"), /New\./);
    assert.equal(readdirSync(join(f.dir, "skills", "removed")).length, 1, "the old copy is kept aside");
  } finally { f.done(); }
});

test("removing keeps a copy in GrantTap's folder, takes only a link's own name, and works for one turned off", () => {
  const f = fixture();
  try {
    const shared = join(f.root, "elsewhere", "linked");
    mkdirSync(shared, { recursive: true });
    writeFileSync(join(shared, "SKILL.md"), body("linked"));
    mkdirSync(join(f.home, ".claude", "skills"), { recursive: true });
    symlinkSync(shared, f.at(".claude", "linked"));
    assert.deepEqual(f.ask("remove", "linked"), { ok: true });
    assert.throws(() => lstatSync(f.at(".claude", "linked")));
    assert.ok(existsSync(join(shared, "SKILL.md")), "what a link leads to is not touched");

    f.write(".codex", "old");
    f.ask("off", "old");
    assert.deepEqual(f.ask("remove", "old"), { ok: true });
    assert.equal(f.row("old"), undefined);
    assert.equal(f.settings().skillOverrides, undefined, "no switch is left behind in Claude Code");
    const removed = join(f.dir, "skills", "removed");
    assert.ok(readdirSync(removed).some(day => day.startsWith("2026-12-29-") && existsSync(join(removed, day, "old", "SKILL.md"))));
    assert.deepEqual(f.ask("remove", "old"), { ok: false, reason: "missing" });
  } finally { f.done(); }
});

test("a text is read, changed in every equal copy, and refused when it moved on or lost its name", () => {
  const f = fixture();
  try {
    f.write(".claude", "deploy"); f.write(".agents", "deploy"); f.write(".codex", "deploy", body("deploy", "Its own."));
    const read = f.ask("read", "deploy");
    assert.ok(read.ok && read.text === body("deploy"));
    const digest = read.ok ? read.digest! : "";
    const next = body("deploy", "Better steps.");
    assert.deepEqual(f.ask("edit", "deploy", { text: "No header", digest }), { ok: false, reason: "invalid" });
    assert.deepEqual(f.ask("edit", "deploy", { text: body("other"), digest }), { ok: false, reason: "invalid" });
    assert.ok(f.ask("edit", "deploy", { text: next, digest }).ok);
    for (const agent of [".claude", ".agents"]) assert.equal(readFileSync(join(f.at(agent, "deploy"), "SKILL.md"), "utf8"), next);
    assert.match(readFileSync(join(f.at(".codex", "deploy"), "SKILL.md"), "utf8"), /Its own/);
    assert.deepEqual(f.ask("edit", "deploy", { text: next, digest }), { ok: false, reason: "changed" });
    assert.deepEqual(readdirSync(f.at(".claude", "deploy")), ["SKILL.md"], "no temporary file stays");
    f.ask("off", "deploy");
    assert.ok(f.ask("read", "deploy").ok, "one turned off can still be read and edited");
    assert.deepEqual(f.ask("read", "nowhere"), { ok: false, reason: "missing" });
  } finally { f.done(); }
});

test("a plugin is turned off whole; it and claude.ai's Skills are not removed or edited here", () => {
  const f = fixture();
  try {
    const plugin = join(f.root, "plugin");
    mkdirSync(join(plugin, "skills", "viz"), { recursive: true });
    writeFileSync(join(plugin, "skills", "viz", "SKILL.md"), body("viz"));
    mkdirSync(join(f.home, ".claude", "plugins"), { recursive: true });
    writeFileSync(join(f.home, ".claude", "plugins", "installed_plugins.json"),
      JSON.stringify({ plugins: { "data@market": [{ scope: "user", installPath: plugin, version: "1.0" }] } }));
    f.write(".claude", join("synced", "account", "pdf"), body("pdf"));
    assert.deepEqual(f.ask("remove", "data (plugin)"), { ok: false, reason: "managed" });
    assert.deepEqual(f.ask("read", "pdf"), { ok: false, reason: "managed" });
    assert.ok(f.ask("off", "data (plugin)").ok);
    assert.deepEqual(f.settings().enabledPlugins, { "data@market": false });
    assert.equal(f.row("data (plugin)")?.source, "Claude Code plugin · off · every project");
    assert.ok(f.ask("on", "data (plugin)").ok);
    assert.equal(f.row("data (plugin)")?.source, "Claude Code plugin · every project");
    assert.ok(f.ask("off", "pdf").ok);
    assert.equal(f.settings().skillOverrides.pdf, "off");
    assert.equal(f.row("pdf")?.source, "claude.ai Skills · off · every project");
  } finally { f.done(); }
});

test("settings Claude Code cannot be asked to change are left alone, and the Skill is off all the same", () => {
  const f = fixture();
  try {
    writeFileSync(join(f.home, ".claude", "settings.json"), "{ broken");
    f.write(".codex", "foundry");
    assert.deepEqual(f.ask("off", "foundry"), { ok: true });
    assert.equal(readFileSync(join(f.home, ".claude", "settings.json"), "utf8"), "{ broken");
    assert.ok(!existsSync(f.at(".codex", "foundry")));
    assert.deepEqual(f.ask("on", "foundry"), { ok: true });
    assert.ok(existsSync(f.at(".codex", "foundry")));
  } finally { f.done(); }
});

test("the hooks refuse a Skill turned off, in every chat", () => {
  const f = fixture(), before = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CONFIG_DIR = f.dir;
  try {
    f.write(".claude", "foundry");
    assert.equal(blockedSessionCapability("any-chat", "Skill", { skill: "foundry" }), null);
    f.ask("off", "foundry");
    assert.match(blockedSessionCapability("any-chat", "Skill", { skill: "foundry" })?.reason ?? "", /turned skill “foundry” off/);
    assert.equal(blockedSessionCapability("any-chat", "Skill", { skill: "deploy" }), null);
  } finally {
    if (before === undefined) delete process.env.GRANTTAP_CONFIG_DIR; else process.env.GRANTTAP_CONFIG_DIR = before;
    f.done();
  }
});

test("the request and the answer carry exactly what each action needs", () => {
  const base = { type: "skill.manage", requestId: "r1", endpointId: "mac-1", name: "deploy", createdAt: 1 } as const;
  const digest = "a".repeat(64);
  for (const action of ["off", "on", "remove", "read"] as const) {
    assert.ok(SkillManage.safeParse({ ...base, action }).success);
    assert.equal(SkillManage.safeParse({ ...base, action, text: "x" }).success, false);
  }
  assert.ok(SkillManage.safeParse({ ...base, action: "edit", text: "x", digest }).success);
  assert.equal(SkillManage.safeParse({ ...base, action: "edit", text: "x" }).success, false);
  const answer = { type: "skill.manage.result", requestId: "r1", endpointId: "mac-1", name: "deploy", checkedAt: 1 } as const;
  assert.ok(SkillManageResult.safeParse({ ...answer, action: "read", ok: true, text: "x", digest }).success);
  assert.equal(SkillManageResult.safeParse({ ...answer, action: "off", ok: false }).success, false);
});
