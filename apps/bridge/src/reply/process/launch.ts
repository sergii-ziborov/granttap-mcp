import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { retryPrelaunch } from '../prelaunch';
import { survivalEnabled, type RunParser } from '../survival';
import { prepareSurvivableRun, type SurvivableRun } from '../survival/run';

export async function launchProvider(input: {
  command: string; args: string[]; key?: string; stdin?: string; timeoutMs: number;
  options: SpawnOptions; parser?: RunParser; admission: boolean;
}): Promise<{ child: ChildProcess; run?: SurvivableRun }> {
  const { command, args, key, stdin, timeoutMs, options, parser, admission } = input;
  const launched = await retryPrelaunch(async () => {
    const run = parser && survivalEnabled()
      ? prepareSurvivableRun({ command, abortKey: key, parser, timeoutMs, stdin, admission }) : undefined;
    try {
      const child = spawn(command, args, {
        ...options, stdio: run ? run.stdio : [stdin == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
      // With no PID, spawn reports its OS error asynchronously. The CLI has not read the prompt.
      if (!child.pid) await new Promise<never>((_, reject) => child.once('error', reject));
      return { child, run };
    } catch (error) {
      run?.abandon();
      throw error;
    }
  }, timeoutMs, key);
  launched.run?.spawned(launched.child);
  return launched;
}
