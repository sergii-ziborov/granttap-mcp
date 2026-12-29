import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "./ledger";

type Settings = Record<string, unknown>;
const table = (value: unknown): Settings =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Settings : {};

/** Changes Claude Code's user settings and keeps everything else in them. A file it cannot read is left alone. */
function change(home: string, edit: (settings: Settings) => void): void {
  const path = join(home, ".claude", "settings.json");
  if (!existsSync(path)) {
    const settings: Settings = {};
    edit(settings);
    replaceFile(path, `${JSON.stringify(settings, null, 2)}\n`, 0o600);
    return;
  }
  const real = realpathSync(path);
  const parsed: unknown = JSON.parse(readFileSync(real, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error("Claude Code settings are not an object");
  edit(parsed as Settings);
  replaceFile(real, `${JSON.stringify(parsed, null, 2)}\n`, statSync(real).mode & 0o777);
}

/** Sets one Skill's own switch in Claude Code (`skillOverrides`), or clears it with null; answers what it was. */
export function setClaudeSkill(home: string, name: string, value: string | null): string | null {
  let before: string | null = null;
  change(home, settings => {
    const overrides = { ...table(settings.skillOverrides) };
    before = typeof overrides[name] === "string" ? overrides[name] as string : null;
    if (value === null) delete overrides[name]; else overrides[name] = value;
    if (Object.keys(overrides).length > 0) settings.skillOverrides = overrides; else delete settings.skillOverrides;
  });
  return before;
}

/** Claude Code's plugins are turned off whole, the way its own `/plugin` does it. */
export function setClaudePlugin(home: string, key: string, enabled: boolean): void {
  change(home, settings => { settings.enabledPlugins = { ...table(settings.enabledPlugins), [key]: enabled }; });
}
