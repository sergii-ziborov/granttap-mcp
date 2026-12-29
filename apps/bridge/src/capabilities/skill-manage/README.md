# Managing Skills from the phone

Public entries: `handleSkillManage` (`skill.manage`), `manageSkill`, `isSkillOff`.

- `index.ts`: turn off, turn on, remove, read and edit one Skill of this computer.
- `folders.ts`: the personal folders of a Skill, moving them whole, its SKILL.md text.
- `claude-settings.ts`: `skillOverrides` and `enabledPlugins` in Claude Code's user settings.
- `ledger.ts`: `skills/off.json` in GrantTap's folder, which the hooks read too.

**Off** means no agent on the computer sees it: personal folders (`~/.claude`, `~/.agents`, `~/.codex`,
`~/.cursor`) move to `skills/off`, Claude Code hides the name through `skillOverrides`, and a plugin is disabled
whole. The Claude Code, Codex and Cursor hooks refuse the Skill as well, for chats that had already read about
it. **On** puts everything back, with the setting Claude Code had before.

**Remove** moves the folders to `skills/removed`; nothing is erased. A link is moved, never what it leads to.
A plugin's, claude.ai's or a repository's Skill can only be turned off here (`managed`): its owner would put it
back, or a repository would change without a commit.

**Edit** replaces SKILL.md in every copy that still has the text the phone read (`digest`), and keeps the name.

Known limit: Codex and Cursor read a repository's own Skill as a plain file, so only Claude Code hides that one.

License: this module is distributed under the GrantTap Commercial Source License in the repository-root `LICENSE` file.
