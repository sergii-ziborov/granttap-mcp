import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SkillShare, SkillShareResult } from "../../../../../../packages/protocol/schema";
import { readComputerSkills } from "../../computer-skills";
import { createComputerSkill, shareProjectSkill, skillFolderName } from "..";

function skill(root: string, folder: string, name = folder, extra?: Record<string, string>) {
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, folder, "SKILL.md"), `---\nname: ${name}\ndescription: What ${name} does.\n---\nSteps.\n`);
  for (const [file, body] of Object.entries(extra ?? {})) writeFileSync(join(root, folder, file), body);
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "granttap-skill-share-"));
  const repo = join(root, "repo"), home = join(root, "home");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(home, { recursive: true });
  return { root, repo, home, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("a repository's Skill becomes one every project on the computer can use, once", () => {
  const f = fixture();
  try {
    skill(join(f.repo, ".claude", "skills"), "release-check", "release-check", { "check.sh": "echo ok\n" });
    assert.deepEqual(shareProjectSkill("release-check", [f.repo], f.home), { ok: true, name: "release-check" });
    for (const place of [join(f.home, ".claude", "skills"), join(f.home, ".agents", "skills")]) {
      assert.equal(readFileSync(join(place, "release-check", "check.sh"), "utf8"), "echo ok\n", "the whole folder travels");
    }
    assert.ok(readComputerSkills(f.home).some(item => item.name === "release-check" && item.source === "Claude Code · every project"));
    assert.deepEqual(shareProjectSkill("release-check", [f.repo], f.home), { ok: true, name: "release-check" },
      "sharing the same Skill again changes nothing");
    writeFileSync(join(f.repo, ".claude", "skills", "release-check", "check.sh"), "echo changed\n");
    assert.deepEqual(shareProjectSkill("release-check", [f.repo], f.home), { ok: false, name: "release-check", reason: "exists" },
      "a different Skill already shared under that name is left alone");
    assert.deepEqual(shareProjectSkill("nowhere", [f.repo, undefined], f.home), { ok: false, name: "nowhere", reason: "missing" });
  } finally { f.done(); }
});

test("a Skill that links out of its folder is not copied", () => {
  const f = fixture();
  try {
    skill(join(f.repo, ".agents", "skills"), "linked");
    symlinkSync("/etc/hosts", join(f.repo, ".agents", "skills", "linked", "hosts"));
    const outcome = shareProjectSkill("linked", [f.repo], f.home);
    assert.equal(outcome.ok, false);
    assert.ok(!existsSync(join(f.home, ".claude", "skills", "linked")));
  } finally { f.done(); }
});

test("a new Skill written on the phone gets a folder agents accept, its description and instructions", () => {
  const f = fixture();
  try {
    assert.equal(skillFolderName("Проверка релиза: iOS"), "proverka-relize-ios".replace("relize", "reliza"));
    assert.equal(skillFolderName("  Deploy  Site! "), "deploy-site");
    assert.equal(skillFolderName("!!!"), undefined);
    const outcome = createComputerSkill("Deploy Site", 'Ships the site: build, stage "first", then swap.', "1. Build.\n2. Stage.\n", f.home);
    assert.deepEqual(outcome, { ok: true, name: "deploy-site" });
    const body = readFileSync(join(f.home, ".claude", "skills", "deploy-site", "SKILL.md"), "utf8");
    assert.match(body, /^---\nname: deploy-site\ndescription: "Ships the site: build, stage \\"first\\", then swap\."\n---\n\n1\. Build\.\n2\. Stage\.\n$/);
    assert.ok(existsSync(join(f.home, ".agents", "skills", "deploy-site", "SKILL.md")));
    assert.deepEqual(createComputerSkill("deploy site", "Again.", "Again.", f.home), { ok: false, name: "deploy-site", reason: "exists" });
    assert.deepEqual(createComputerSkill("!!!", "x", "y", f.home), { ok: false, name: "!!!", reason: "invalid" });
    assert.ok(readComputerSkills(f.home).some(item => item.name === "deploy-site"));
  } finally { f.done(); }
});

test("the request and answer carry exactly what each action needs", () => {
  const base = { type: "skill.share", requestId: "r1", endpointId: "mac-1", createdAt: 1 } as const;
  assert.ok(SkillShare.safeParse({ ...base, action: "share", name: "release-check", projectId: "p1" }).success);
  assert.ok(SkillShare.safeParse({ ...base, action: "create", name: "x", description: "d", instructions: "i" }).success);
  assert.equal(SkillShare.safeParse({ ...base, action: "share", name: "x" }).success, false);
  assert.equal(SkillShare.safeParse({ ...base, action: "create", name: "x", projectId: "p1", description: "d", instructions: "i" }).success, false);
  const result = { type: "skill.share.result", requestId: "r1", endpointId: "mac-1", name: "x", checkedAt: 1 } as const;
  assert.ok(SkillShareResult.safeParse({ ...result, ok: true }).success);
  assert.ok(SkillShareResult.safeParse({ ...result, ok: false, reason: "exists" }).success);
  assert.equal(SkillShareResult.safeParse({ ...result, ok: true, reason: "exists" }).success, false);
});
