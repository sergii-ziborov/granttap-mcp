import type { CodingAgent, SessionInfo, UserAttachment } from '../../../../packages/protocol/schema';
import type { DeliveryOptions, ReplyResult } from '../reply';
import { presentableTitle } from '../sessions/support/activity-helpers';
import { TransferPersistence } from './persistence';
import { withQueueNote } from '../task-dispatch/queue-note';
import type { PreparedTransfer } from './records';
import type { MeshStore } from '../mesh/store';
import { recoverCodexTransfer } from './codex-recovery';
import { transferPromptIntro } from './prompt';
export type { PreparedTransfer, TransferPreparation } from './records';

type TransferProvider = {
  start: (request: { provider: CodingAgent; text: string; cwd: string; attachments: UserAttachment[];
    model?: string; effort?: string; operationKey: string; onNativeSession: (sessionId: string) => void }) => Promise<ReplyResult>;
  resume: (session: SessionInfo, text: string, attachments: UserAttachment[], options: DeliveryOptions) => Promise<ReplyResult>;
  /** False when the provider holds no conversation under this id: the launch ended before the agent opened it. */
  opened?: (provider: CodingAgent, nativeSessionId: string) => boolean;
};
const interrupted = (): ReplyResult => ({ ok: false,
  error: 'The first transfer turn was interrupted. Inspect the destination provider before starting another execution.' });
/** A transport retry arrives within minutes; a message sent after this long is the person deliberately trying again. */
const RESTART_AFTER_MS = 10 * 60_000;
const interruptedUnopened = (): ReplyResult => ({ ok: false,
  error: 'The first transfer turn was interrupted before the agent opened a chat. Send the message again after ten minutes to start it again.' });

/** Prepared executions are visible immediately and start with a person's first message: the comment of the move, or the one sent after it. */
export class PreparedTaskTransfers extends TransferPersistence {
  reconcileCatalogOwnership(store: MeshStore, computerId: string): number {
    return store.reconcilePreparedTransfers(this.records().filter(row => row.capsule.targetComputer === computerId), row => {
      try { this.readContext(row); return true; } catch { return false; }
    });
  }

  catalog(native: SessionInfo[]): SessionInfo[] {
    const records = this.records();
    const nativeIds = new Set(records.flatMap(row => row.nativeSessionId ?? []));
    const rows = records.map(row => {
      const current = this.reconcileExecution(row, native, nativeIds);
      if (current.nativeSessionId) nativeIds.add(current.nativeSessionId);
      return current;
    });
    const ordinary = native.filter(row => !nativeIds.has(row.sessionId)
      && !rows.some(prepared => prepared.sessionId === row.sessionId));
    return [...ordinary, ...rows.map(row => {
      const actual = native.find(session => session.sessionId === row.nativeSessionId);
      // The Task's name, saved when it moved; one saved with a host's wrapper reads without it.
      return { ...this.session(row), ...actual, sessionId: row.sessionId, title: presentableTitle(row.title),
        projectId: row.projectId, taskId: row.capsule.taskId, computerId: row.capsule.targetComputer,
        cwd: row.workspace, worktree: row.capsule.workspaceMode ? undefined : row.workspace, branch: row.branch };
    })];
  }

  private reconcileExecution(row: PreparedTransfer, native: SessionInfo[], nativeIds: ReadonlySet<string>): PreparedTransfer {
    if (row.phase === 'starting' && !ownerAlive(row.ownerPid)) {
      row = this.update(row.sessionId, current => current.phase === 'starting' && !ownerAlive(current.ownerPid)
        ? { ...current, phase: 'uncertain', updatedAt: Date.now() } : current);
    }
    if (row.capsule.targetProvider !== 'codex' || row.phase !== 'uncertain' || row.nativeSessionId) return row;
    const nativeSessionId = recoverCodexTransfer(row, this.providerContextFile(row.sessionId), native, nativeIds);
    if (!nativeSessionId) return row;
    return this.update(row.sessionId, current =>
      current.phase === 'uncertain' && !current.nativeSessionId && current.updatedAt === row.updatedAt
        ? { ...current, phase: 'active', nativeSessionId, ownerPid: undefined, updatedAt: Date.now() } : current);
  }

  /** Without a provider, the id alone names the run: every provider's ids are unique. */
  executionForNative(provider: string | undefined, nativeId: string): PreparedTransfer | undefined {
    return this.records().find(row => row.nativeSessionId === nativeId
      && (provider === undefined || row.capsule.targetProvider === provider));
  }

  nativeSession(session: SessionInfo): SessionInfo {
    if (!session.sessionId.startsWith('transfer-')) return session;
    const row = this.load(session.sessionId);
    return row?.nativeSessionId ? { ...session, sessionId: row.nativeSessionId } : session;
  }

  async deliver(id: string, text: string, attachments: UserAttachment[], options: DeliveryOptions,
    provider: TransferProvider, now = Date.now()): Promise<ReplyResult | undefined> {
    if (!/^transfer-[a-f0-9]{48}$/.test(id)) return undefined;
    let row = this.load(id);
    if (!row) return { ok: false, error: 'The prepared transfer is unavailable.' };
    // The phone messages queued behind this one, counted by the caller as the prompt is written.
    const queued = typeof options.queuedBehind === 'number' ? options.queuedBehind : undefined;
    const message = withQueueNote(text, queued);
    if (row.phase === 'active' && row.nativeSessionId) {
      const result = await provider.resume({ ...this.session(row), sessionId: row.nativeSessionId }, message, attachments, options);
      return result.ok ? { ...result, sessionId: id } : result;
    }
    if (row.phase === 'uncertain' && row.nativeSessionId
      && provider.opened?.(row.capsule.targetProvider as CodingAgent, row.nativeSessionId) === false) {
      // Claude Code is given its id before it starts, so an id alone does not prove that a chat was opened.
      row = this.update(id, current => current.phase === 'uncertain' ? { ...current, nativeSessionId: undefined } : current);
    }
    if (row.phase === 'uncertain') {
      // The launch that owned this transfer is over, whoever ran it. It used to refuse every later message for good.
      if (row.nativeSessionId) {
        // The agent did open its chat: the person's next message continues it, and nothing is started twice.
        const result = await provider.resume({ ...this.session(row), sessionId: row.nativeSessionId }, message, attachments, options);
        if (!result.ok) return result;
        this.update(id, current => current.phase === 'uncertain' ? { ...current, phase: 'active', updatedAt: Date.now() } : current);
        return { ...result, sessionId: id };
      }
      if (now - row.updatedAt < RESTART_AFTER_MS) return interruptedUnopened();
      row = this.update(id, current => current.phase === 'uncertain' && !current.nativeSessionId
        ? { ...current, phase: 'prepared', ownerPid: undefined, updatedAt: Date.now() } : current);
    }
    if (row.phase !== 'prepared') return interrupted();
    let ownsLaunch = false;
    try {
      const context = this.readContext(row);
      row = this.update(id, current => {
        if (current.phase !== 'prepared') throw new Error('This transfer is already starting.');
        return { ...current, phase: 'starting', ownerPid: process.pid, updatedAt: Date.now() };
      });
      ownsLaunch = true;
      const result = await provider.start({ provider: row.capsule.targetProvider as CodingAgent,
        // The line follows the whole opening prompt, as its own paragraph, so the transcript views can remove it.
        text: withQueueNote(this.prompt(row, context, text), queued), cwd: row.workspace, attachments,
        model: options.model ?? row.capsule.targetModel, effort: options.effort, operationKey: id,
        onNativeSession: nativeId => {
          if (!/^[a-zA-Z0-9_-]{1,256}$/.test(nativeId)) throw new Error('Invalid native session identity');
          this.update(id, current => {
            if (current.phase !== 'starting' || current.ownerPid !== process.pid
              || current.nativeSessionId && current.nativeSessionId !== nativeId) {
              throw new Error('The transfer no longer owns this provider launch');
            }
            return { ...current, nativeSessionId: nativeId, updatedAt: Date.now() };
          });
        } });
      if (!result.ok || !result.sessionId) {
        this.update(id, current => ({ ...current, phase: 'uncertain', updatedAt: Date.now() }));
        return result.ok ? interrupted() : result;
      }
      this.update(id, current => {
        if (current.nativeSessionId && current.nativeSessionId !== result.sessionId) {
          throw new Error('The result belongs to a different native session');
        }
        return { ...current, phase: 'active', nativeSessionId: result.sessionId, updatedAt: Date.now() };
      });
      return { ...result, sessionId: id };
    } catch {
      // Starting is durable before invoking a provider; an ambiguous attempt is never replayed.
      const current = this.load(id);
      if (ownsLaunch && current?.phase === 'starting') this.update(id, value => ({ ...value, phase: 'uncertain', updatedAt: Date.now() }));
      return interrupted();
    }
  }

  private session(row: PreparedTransfer): SessionInfo {
    return { sessionId: row.sessionId, agent: row.capsule.targetProvider as CodingAgent,
      projectId: row.projectId, taskId: row.capsule.taskId, computerId: row.capsule.targetComputer,
      title: presentableTitle(row.title), cwd: row.workspace,
      worktree: row.capsule.workspaceMode ? undefined : row.workspace, branch: row.branch,
      model: row.capsule.targetModel, summary: row.capsule.currentStatus,
      state: row.phase === 'starting' ? 'working' : row.phase === 'uncertain' ? 'waiting' : 'idle',
      startedAt: row.acceptedAt, lastActivityAt: row.updatedAt, tokensSession: 0, tokensLastTurn: 0 };
  }

  private prompt(row: PreparedTransfer, context: string, message: string): string {
    const location = this.providerContextPath(row.sessionId);
    const inline = !context.startsWith('{') && Buffer.byteLength(context) <= 32_000 ? `\n<prior-visible-context>\n${context}\n</prior-visible-context>` : '';
    return transferPromptIntro(row, location) + inline
      + `\n<current-user-request>\n${message}\n</current-user-request>`;
  }
}

export { captureTransferContext } from './context';
export { transferDigest } from './persistence';

function ownerAlive(pid?: number): boolean {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
export { chatIdOf, localTaskTransfers } from './runtime/local';
export { transferHistory, transferredImage } from './projection';
export type { TransferNotice } from "./continuation";
export { localTransferContinuations, TransferContinuations } from './continuation';

