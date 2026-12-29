import { join } from "node:path";

/** The folders where each agent keeps Skills for every project, and the source a row from there names. */
export function personalSkillRoots(home: string): { root: string; source: string }[] {
  return [
    { root: join(home, ".claude", "skills"), source: "Claude Code · every project" },
    { root: join(home, ".agents", "skills"), source: "Agent Skills (~/.agents) · every project" },
    { root: join(home, ".codex", "skills"), source: "Codex · every project" },
    { root: join(home, ".cursor", "skills"), source: "Cursor · every project" },
    { root: join(home, ".cursor", "skills-cursor"), source: "Cursor · every project" },
  ];
}
