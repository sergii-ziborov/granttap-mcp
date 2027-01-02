import {redactSecrets} from '../../../telemetry/command-preview';

/** What kind of background work a launch started; the phone words it. */
export type BackgroundKind = 'command' | 'agent' | 'monitor' | 'workflow' | 'wakeup';

const LAUNCHES: [BackgroundKind, RegExp, RegExp][] = [
  ['command', /^Command running in background with ID: /, /with ID: ([\w-]+)/],
  ['agent', /^Async agent launched/, /agentId: ([\w-]+)/],
  ['monitor', /^Monitor started \(task /, /\(task ([\w-]+)/],
  ['workflow', /^Workflow launched in background/, /Task ID: ([\w-]+)/],
];
const TITLE_MAX = 160;

/** One line a person can read, without secrets. */
function line(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const first = redactSecrets(value.slice(0, 2_000)).split('\n').map(part => part.trim()).find(Boolean);
  return first ? first.replace(/\s+/g, ' ').slice(0, TITLE_MAX) : undefined;
}

/** The agent's own description of the work, or the reason of a wakeup, or the command itself. */
export function backgroundTitle(input: any): string | undefined {
  return line(input?.description) ?? line(input?.reason) ?? line(input?.command);
}

/** Reads the tool's answer: what it left running, and under which id Claude Code reports about it. */
export function backgroundLaunch(body: string): {kind: BackgroundKind; taskId?: string; title?: string} | undefined {
  for (const [kind, start, id] of LAUNCHES) {
    if (!start.test(body)) continue;
    return {kind, taskId: id.exec(body)?.[1], title: kind === 'workflow' ? line(/^Summary: (.+)$/m.exec(body)?.[1]) : undefined};
  }
}
