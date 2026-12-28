import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { spawnTool } from '../../tools/launch';
import { retryPrelaunch } from '.';
import { survivalEnabled, type RunParser } from '../survival';
import { prepareSurvivableRun, type SurvivableRun } from '../survival/run';

export function launchProvider<T>(input: {
  command: string; args: string[]; key?: string; stdin?: string; openInput?: boolean; timeoutMs: number;
  options: SpawnOptions; parser?: RunParser; admission: boolean;
}, watch: (child: ChildProcess, run?: SurvivableRun) => Promise<T>): Promise<{ result: Promise<T> }> {
  const { command, args, key, stdin, openInput, timeoutMs, options, parser, admission } = input;
  return retryPrelaunch(() => {
    const run = parser && survivalEnabled()
      ? prepareSurvivableRun({ command, abortKey: key, parser, timeoutMs, stdin, openInput, admission }) : undefined;
    let child: ChildProcess;
    try {
      child = spawnTool(command, args, {
        ...options, stdio: run ? run.stdio : [stdin == null && !openInput ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      discardFailedStage(run);
      throw error;
    }
    // With no PID, spawn reports its OS error asynchronously. The CLI has not read the prompt.
    if (!child.pid) return new Promise<never>((_, reject) => child.once('error', error => {
      discardFailedStage(run);
      reject(error);
    }));
    // Install process tracking before yielding back to any other code that can stop it.
    // The launched child's result settles outside the retry loop.
    const result = new Promise<T>((resolve, reject) => {
      run?.spawned(child);
      void watch(child, run).then(resolve, reject);
    });
    return { result };
  }, timeoutMs, key);
}

function discardFailedStage(run?: SurvivableRun): void {
  try { run?.abandon(); }
  catch { /* Preserve the launch error so resource recovery can still run. */ }
}
