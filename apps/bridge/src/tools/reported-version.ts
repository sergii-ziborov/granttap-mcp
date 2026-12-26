import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { parseVersionOutput, stripAnsi } from './version';

const exec = promisify(execFile);
type Probe = { identity: string; retryAt: number; version: Promise<string | undefined> };
const probes = new Map<string, Probe>();

/**
 * What an installed CLI answers to `--version`, for one whose install states no version (agy, Kimi Code).
 * Asked once until the binary changes, without holding up the monitor; never starts a turn or signs in.
 */
export async function reportedVersion(command: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  try {
    const path = await realpath(command);
    const file = await stat(path);
    const identity = `${file.dev}:${file.ino}:${file.mtimeMs}:${file.ctimeMs}:${file.size}`;
    const known = probes.get(path);
    if (known?.identity === identity && Date.now() < known.retryAt) return known.version;
    const current: Probe = {
      identity,
      retryAt: Infinity,
      version: exec(path, ['--version'], { env, timeout: 2_000, killSignal: 'SIGKILL', maxBuffer: 8_192 })
        .then(({ stdout, stderr }) => parseVersionOutput(stripAnsi(stdout + '\n' + stderr)))
        .catch(() => undefined),
    };
    probes.set(path, current);
    const version = await current.version;
    if (!version) current.retryAt = Date.now() + 30_000;
    return version;
  } catch { return undefined; }
}
