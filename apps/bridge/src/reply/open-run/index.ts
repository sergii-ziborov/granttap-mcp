/**
 * A Claude run whose input stays open, so a message from the phone reaches the chat while only background work
 * its last turn left keeps the process going, or, sent with Send now, in the middle of a turn. See README.md.
 */
import { randomUUID } from 'node:crypto';
import type { Writable } from 'node:stream';
import type { ReplyResult } from '../payload/types';
import { CLAUDE_BACKGROUND_CEILING_MS } from '../background-wait/ceiling';
import { ClaudeOutput, messageIdFrom, type ClaudeRow } from './output';

export { ownAnswer } from './output';

/** The flags that let a `claude -p` run take its prompt, and later messages, through its input. */
export const OPEN_INPUT_ARGS = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--replay-user-messages'];
/** Background work that ended starts a turn of its own at once; without one the run may end. */
const SETTLE_MS = 5_000;
const CONTROL_MS = 10_000;

export type RunSettings = { model?: string; permissionMode?: string; effort?: string; disabledMcp?: string };
/** The process never read the message, so it can be sent another way. Compared by identity. */
export const NOT_TAKEN: ReplyResult = { ok: false, error: 'Claude Code ended before it took this message.' };
/** `midTurn`: written while a turn was going on, and that turn has not ended since. */
type Pending = { id?: string; taken: boolean; midTurn?: boolean; settle?: (result: ReplyResult) => void };

const open = new Map<string, OpenClaudeRun>();

export class OpenClaudeRun {
  private input?: Writable;
  private begun = false;
  private idle = false;
  private tasks = 0;
  private closed = false;
  private pending?: Pending;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly controls = new Map<string, (error?: string) => void>();
  private readonly output = new ClaudeOutput((row, line) => this.row(row, line));
  /** A message was handed over: the run's deadline starts again. */
  onMessage: () => void = () => {};

  constructor(readonly sessionId: string, private readonly prompt: string, private settings: RunSettings,
    private readonly parse: (stdout: string) => ReplyResult) {}

  /** The process started: it gets its prompt, and the chat can find it. */
  started(input: Writable | null): void {
    if (!input) return;
    this.input = input;
    // A CLI that ended before it read everything closes the pipe; its exit says how the run went.
    input.on('error', () => this.end());
    open.set(this.sessionId, this);
    this.write({ type: 'user', message: { role: 'user', content: this.prompt } });
  }

  take(chunk: string): string { this.output.take(chunk); return this.output.answer(); }
  /** The run's own turn was answered, whatever the process did afterwards. */
  get answered(): boolean { return this.output.own !== ''; }

  /** The turn has ended, background work keeps the process, and nothing else was handed to it. */
  accepts(settings: RunSettings): boolean {
    return !!this.input && !this.closed && this.idle && this.tasks > 0 && !this.pending
      && settings.disabledMcp === this.settings.disabledMcp
      // Claude Code enters Bypass permissions only in a process that was started with it.
      && (settings.permissionMode !== 'bypassPermissions' || this.settings.permissionMode === 'bypassPermissions');
  }

  /**
   * A turn is going on and takes a message between two of its steps, with the settings it runs with. A message
   * that needs another mode, model or MCP choice waits for the turn to end.
   */
  acceptsMidTurn(settings: RunSettings): boolean {
    return !!this.input && !this.closed && this.begun && !this.idle && !this.pending
      && settings.disabledMcp === this.settings.disabledMcp
      && (settings.permissionMode ?? 'default') === (this.settings.permissionMode ?? 'default')
      && (!settings.model || settings.model === this.settings.model);
  }

  /** Keeps the input open for a message being prepared. */
  reserve(): void { this.pending = { taken: false }; clearTimeout(this.timer); }
  /** The message was not prepared after all. */
  release(): void {
    if (this.pending?.settle) return;
    this.pending = undefined;
    this.rest();
  }

  async send(text: string, settings: RunSettings): Promise<ReplyResult> {
    // A turn going on keeps what it runs with; `acceptsMidTurn` let through only a message that agrees.
    if (this.idle && !await this.apply(settings) || this.closed || !this.pending) { this.release(); return NOT_TAKEN; }
    const id = messageIdFrom(randomUUID());
    return new Promise(resolve => {
      this.pending = { id, taken: false, midTurn: !this.idle, settle: resolve };
      this.onMessage();
      this.write({ type: 'user', uuid: id, message: { role: 'user', content: text } });
    });
  }

  /** The process ended. `stopped`: the outcome when the person stopped it. */
  ended(stopped?: ReplyResult): void {
    this.end();
    if (open.get(this.sessionId) === this) open.delete(this.sessionId);
    for (const answer of this.controls.values()) answer('the run ended');
    const pending = this.pending;
    this.pending = undefined;
    pending?.settle?.(stopped ?? (pending.taken
      ? { ok: false, error: 'Claude Code stopped before it finished this turn. Its work so far is in the chat.' } : NOT_TAKEN));
  }

  /** What the phone chose for this turn, where it differs from what the process runs with. */
  private async apply(next: RunSettings): Promise<boolean> {
    const { model, effort } = next, mode = next.permissionMode ?? 'default';
    if (mode !== (this.settings.permissionMode ?? 'default')) {
      if (await this.control({ subtype: 'set_permission_mode', mode })) return false;
    }
    if (model && model !== this.settings.model) {
      if (await this.control({ subtype: 'set_model', model })) return false;
    }
    if (effort && effort !== this.settings.effort) {
      const error = await this.control({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } });
      if (error) process.stderr.write(`[monitor] A running Claude chat kept its effort: ${error.slice(0, 120)}\n`);
    }
    this.settings = { ...this.settings, permissionMode: next.permissionMode, model: model ?? this.settings.model,
      effort: effort ?? this.settings.effort };
    return true;
  }

  /** Resolves with the reason a setting was refused, or nothing. */
  private control(request: Record<string, unknown>): Promise<string | undefined> {
    const id = randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => done('no answer'), CONTROL_MS);
      const done = (error?: string) => { clearTimeout(timer); this.controls.delete(id); resolve(error); };
      this.controls.set(id, done);
      this.write({ type: 'control_request', request_id: id, request });
    });
  }

  private row(row: ClaudeRow, line: string): void {
    if (row.type === 'control_response') {
      const answer = row.response;
      this.controls.get(answer?.request_id ?? '')?.(answer?.subtype === 'success' ? undefined : answer?.error ?? 'refused');
    } else if (row.type === 'system' && row.subtype === 'init') {
      this.begun = true;
      this.idle = false;
      clearTimeout(this.timer);
    } else if (row.type === 'system' && row.subtype === 'background_tasks_changed') {
      this.tasks = row.tasks?.length ?? 0;
      if (this.idle) this.rest(SETTLE_MS);
    } else if (row.isReplay) {
      if (this.pending?.id && row.uuid === this.pending.id) this.taken(this.pending);
    } else if (row.type === 'result') {
      this.idle = true;
      const pending = this.pending;
      if (pending?.taken) {
        this.pending = undefined;
        pending.settle?.(this.parse(line));
      } else if (pending) pending.midTurn = false;
      this.rest();
    }
  }

  /** Read in the middle of a turn, a message is part of it: the chat shows the answer, and the next one may come. */
  private taken(pending: Pending): void {
    pending.taken = true;
    if (!pending.midTurn) return;
    this.pending = undefined;
    pending.settle?.({ ok: true, text: '', sessionId: this.sessionId, delivery: 'native' });
  }

  /**
   * Nothing is being answered. Without background work the input closes and the process ends; with it, the input
   * stays open for the next message as long as Claude Code itself keeps background agents.
   */
  private rest(delay = 0): void {
    clearTimeout(this.timer);
    if (!this.idle || this.pending || this.closed) return;
    const wait = this.tasks > 0 ? CLAUDE_BACKGROUND_CEILING_MS : delay;
    if (wait === 0) { this.end(); return; }
    this.timer = setTimeout(() => this.end(), wait);
    this.timer.unref?.();
  }

  private write(row: Record<string, unknown>): void {
    if (!this.closed) this.input?.write(`${JSON.stringify(row)}\n`);
  }

  private end(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.input?.end();
  }
}

/** The chat's running process, when it can take a message now; `midTurn` also between the steps of a turn. */
export function openRunFor(sessionId: string, settings: RunSettings, midTurn = false): OpenClaudeRun | undefined {
  const run = open.get(sessionId);
  return run?.accepts(settings) || midTurn && run?.acceptsMidTurn(settings) ? run : undefined;
}
