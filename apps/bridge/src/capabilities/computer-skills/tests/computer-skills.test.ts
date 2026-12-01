import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { computerSkills, readComputerSkills } from "..";
import { MeshSnapshot } from "../../../../../../packages/protocol/schema";

function skill(root: string, folder: string, name = folder, description = `What ${name} does.`) {
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, folder, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nBody\n`);
}

test("a computer's Skills for every project: synced, home, agents and enabled plugins, one row per plugin", () => {
  const home = mkdtempSync(join(tmpdir(), "granttap-skills-"));
  try {
    const synced = join(home, ".claude", "skills", "synced", "account-1");
    skill(synced, "pdf");
    skill(synced, "docx");
    skill(join(synced, ".staging", "8667"), "replaced", "stale-copy");
    skill(join(home, ".claude", "skills"), "release-notes");
    skill(join(home, ".agents", "skills"), "microsoft-foundry");
    skill(join(home, ".codex", "skills"), "pdf", "pdf", "Codex's own pdf");
    skill(join(home, ".cursor", "skills-cursor"), "create-rule");
    const vercel = join(home, ".claude", "plugins", "cache", "official", "vercel", "0.56.0");
    for (const name of ["deploy", "env", "domains"]) skill(join(vercel, "skills"), name);
    const off = join(home, ".claude", "plugins", "cache", "official", "off", "1.0.0");
    skill(join(off, "skills"), "hidden");
    writeFileSync(join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: {
      "vercel@official": [{ scope: "user", installPath: vercel, version: "0.56.0" }],
      "off@official": [{ scope: "user", installPath: off, version: "1.0.0" }],
      "project-only@official": [{ scope: "project", installPath: vercel, version: "9" }],
    } }));
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "vercel@official": true, "off@official": false } }));

    const skills = readComputerSkills(home);
    assert.deepEqual(skills.map(item => item.name),
      ["create-rule", "docx", "microsoft-foundry", "pdf", "release-notes", "vercel (plugin)"]);
    const bySkill = Object.fromEntries(skills.map(item => [item.name, item]));
    assert.equal(bySkill.pdf!.source, "claude.ai Skills · every project", "the first place an agent looks wins a shared name");
    assert.equal(bySkill["release-notes"]!.source, "Claude Code · every project");
    assert.equal(bySkill["create-rule"]!.source, "Cursor · every project");
    assert.equal(bySkill["vercel (plugin)"]!.description, "3 Skills: deploy, domains, env");
    assert.equal(bySkill["vercel (plugin)"]!.version, "0.56.0");
    assert.ok(skills.every(item => item.state === "installed"));

    const published = computerSkills("mac-1", home, 1_000);
    assert.ok(published.every(item => item.endpointId === "mac-1"));
    // The rows fit the snapshot every computer and phone reads.
    MeshSnapshot.shape.skills.parse(published);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("an empty home offers no Skills", () => {
  const home = mkdtempSync(join(tmpdir(), "granttap-skills-empty-"));
  try {
    assert.deepEqual(readComputerSkills(home), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
