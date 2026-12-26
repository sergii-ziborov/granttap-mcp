/**
 * What version a command-line tool is, without asking it twice.
 *
 * Known installers write the version into the path itself and are trusted as
 * such; anything else is asked `--version` once, and asked again only when
 * the binary on disk changes. A path that merely contains something
 * version-shaped — every nvm install lives under `node/v22.13.1/` — is never
 * read as the tool's own version.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { launchedTarget, slashed, spawnToolSync } from "./launch";

export const SEMVER = /(\d+)\.(\d+)\.(\d+)/;
const ASK_TIMEOUT_MS = 8_000;
const cache = new Map<string, { key: string; version?: string }>();

/**
 * A version the install layout states: the native Claude installer, the Claude
 * app's copies, Cursor's and Codex's installers, or a Homebrew keg or cask.
 */
export function versionFromLayout(resolvedPath: string): string | undefined {
  // Since 2.1.357 the native installer links `versions/<version>` into `versions/bundles/<version>@<build>/`.
  const claude = /\/\.local\/share\/claude\/versions\/(?:bundles\/)?(\d+\.\d+\.\d+)(?:[/@]|$)|\/claude-code\/(\d+\.\d+\.\d+)\/claude\.app\//
    .exec(resolvedPath);
  if (claude) return claude[1] ?? claude[2];
  const cursor = /\/cursor-agent\/versions\/([^/]+)\//.exec(resolvedPath);
  if (cursor) return cursor[1];
  const grok = /\/\.grok\/downloads\/grok-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-(?:macos|linux|windows)-(?:aarch64|x86_64)(?:\.exe)?$/.exec(resolvedPath);
  if (grok) return grok[1];
  const codex = /\/\.codex\/packages\/standalone\/releases\/(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)[0-9A-Za-z.]*)?)-(?:aarch64|x86_64)-/.exec(resolvedPath);
  if (codex) return codex[1];
  const brew = /\/(?:Cellar|Caskroom)\/[^/]+\/([^/]+)\//.exec(resolvedPath);
  return brew?.[1];
}

/** The version an npm install's own manifest states, read without running anything. */
export function versionFromPackage(resolvedPath: string): string | undefined {
  const marker = "/node_modules/";
  const at = resolvedPath.indexOf(marker);
  if (at < 0) return undefined;
  const rest = resolvedPath.slice(at + marker.length).split("/");
  const packageDir = rest[0]?.startsWith("@") ? rest.slice(0, 2) : rest.slice(0, 1);
  try {
    const manifest = JSON.parse(
      readFileSync(join(resolvedPath.slice(0, at + marker.length), ...packageDir, "package.json"), "utf8"),
    ) as { version?: unknown };
    return typeof manifest.version === "string" && SEMVER.test(manifest.version) ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

/** The bundled CLI's own manifest, rather than its containing desktop app version. */
function versionFromCodexBundle(resolvedPath: string): string | undefined {
  const layout = /^(.*\/codex-cli)\/CodexCLI\.app\/Contents\/MacOS\/codex$/.exec(resolvedPath);
  if (!layout) return undefined;
  try {
    const manifest = JSON.parse(readFileSync(join(layout[1]!, 'codex-package.json'), 'utf8'));
    return manifest.layoutVersion === 1 && manifest.variant === 'codex'
      && typeof manifest.version === 'string' && parseVersionOutput(manifest.version) === manifest.version
      ? manifest.version : undefined;
  } catch { return undefined; }
}

/** Everything a version can be read from without running the tool. */
export function passiveVersion(path: string): string | undefined {
  const resolvedPath = slashed(path);
  return versionFromLayout(resolvedPath) ?? versionFromPackage(resolvedPath) ?? versionFromCodexBundle(resolvedPath);
}

export function parseVersionOutput(output: string): string | undefined {
  return /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?/.exec(output)?.[0];
}

export function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

export type VersionProbe = (path: string) => string | undefined;

/**
 * Ask the tool itself. Only on request — a first run can have side effects (a
 * fresh Grok bootstraps itself into `~/.grok`), so passive status never asks.
 */
export function askVersion(path: string): string | undefined {
  try {
    const result = spawnToolSync(path, ["--version"], {
      encoding: "utf8", timeout: ASK_TIMEOUT_MS, env: { ...process.env, NO_COLOR: "1" },
    });
    return parseVersionOutput(stripAnsi(`${result.stdout ?? ""}\n${result.stderr ?? ""}`));
  } catch {
    return undefined;
  }
}

/**
 * The tool's version: what its install states, else what the probe answers,
 * remembered until the binary changes. Without a probe, nothing is run.
 */
export function binaryVersion(path: string, probe?: VersionProbe): string | undefined {
  let resolved: string;
  let key: string;
  try {
    // An npm shim on Windows: the script it runs states its package's version (`./launch`).
    resolved = realpathSync(launchedTarget(path));
    const stat = statSync(resolved);
    key = `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return undefined;
  }
  const stated = passiveVersion(resolved);
  if (stated) return stated;
  const hit = cache.get(resolved);
  if (hit && hit.key === key) return hit.version;
  if (!probe) return undefined;
  const version = probe(resolved);
  cache.set(resolved, { key, version });
  return version;
}

/** Forget what a path answered: the tool was just replaced. */
export function forgetVersion(path?: string): void {
  if (!path) {
    cache.clear();
    return;
  }
  try {
    cache.delete(realpathSync(path));
  } catch {
    // Nothing remembered for a path that no longer resolves.
  }
}
