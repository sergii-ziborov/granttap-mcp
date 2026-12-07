import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { parseVersionOutput, stripAnsi } from '../../tools/version';
import { lastSuccessfulRecordedTurn } from '../../sessions/recorded-conversations';

const exec = promisify(execFile);
let probe: { identity: string; retryAt: number; version: Promise<string | undefined> } | undefined;

export async function antigravityStatus(command: string, env: NodeJS.ProcessEnv) {
  return {
    version: await reportedVersion(command, env),
    lastSuccessfulTurnAt: lastSuccessfulRecordedTurn('antigravity'),
  };
}

/** Only the installed agy's local version flag. Never starts a turn or signs in. */
async function reportedVersion(command: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  try {
    const path = await realpath(command);
    const file = await stat(path);
    const identity = `${path}:${file.dev}:${file.ino}:${file.mtimeMs}:${file.ctimeMs}:${file.size}`;
    if (probe?.identity === identity && Date.now() < probe.retryAt) return probe.version;
    const current = {
      identity,
      retryAt: Infinity,
      version: exec(path, ['--version'], { env, timeout: 2_000, killSignal: 'SIGKILL', maxBuffer: 8_192 })
        .then(({ stdout, stderr }) => parseVersionOutput(stripAnsi(stdout + '\n' + stderr)))
        .catch(() => undefined),
    };
    probe = current;
    const version = await current.version;
    if (!version) current.retryAt = Date.now() + 30_000;
    return version;
  } catch { return undefined; }
}
