import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { withStoreLock } from '../../../../packages/core/store-file-lock';
import { configDir, writePrivateFile } from '../config';

const Receipt = z.object({ digest: z.string().length(64), phase: z.enum(['sending', 'accepted']),
  turnId: z.string().min(1).max(180).optional(),
  /** The chat, so a restart can find its unconfirmed hand-offs; receipts from before 0.8.226 have none. */
  threadId: z.string().min(1).max(256).optional() }).strict();
type Record = z.infer<typeof Receipt>;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const receiptsDir = () => join(configDir(), 'codex-desktop-deliveries');

/**
 * A restart from the phone: the chat's hand-offs Codex never confirmed are forgotten, so the person can send those
 * messages again. Never touches a confirmed one. Counts what it removed.
 */
export function forgetUnconfirmedCodexDeliveries(threadId: string, dir = receiptsDir()): number {
  let removed = 0;
  let names: string[] = [];
  try { names = readdirSync(dir).filter(name => name.endsWith('.json')); } catch { return 0; }
  for (const name of names) {
    const path = join(dir, name);
    try {
      const record = Receipt.parse(JSON.parse(readFileSync(path, 'utf8')));
      if (record.phase !== 'sending' || record.threadId !== threadId) continue;
      withStoreLock(path, () => rmSync(path, { force: true }));
      removed += 1;
    } catch { /* an unreadable receipt stays as it is */ }
  }
  return removed;
}

/** A crashed or disconnected submission is never replayed as a new native turn. */
export class DesktopReceipt {
  private readonly path: string;
  private readonly digest: string;
  private readonly threadId: string;

  constructor(threadId: string, messageId: string, intent: unknown) {
    this.threadId = threadId;
    this.path = join(receiptsDir(), hash(`${threadId}:${messageId}`) + '.json');
    this.digest = hash(JSON.stringify(intent));
  }

  begin(): 'new' | 'accepted' | 'uncertain' | 'conflict' {
    return withStoreLock(this.path, () => {
      const prior = this.lookup();
      if (prior) return prior;
      this.save({ digest: this.digest, phase: 'sending', threadId: this.threadId });
      return 'new';
    });
  }

  lookup(): 'accepted' | 'uncertain' | 'conflict' | undefined {
    if (!existsSync(this.path)) return undefined;
    const prior = this.read();
    if (prior.digest !== this.digest) return 'conflict';
    return prior.phase === 'accepted' ? 'accepted' : 'uncertain';
  }

  accept(turnId: string): void {
    withStoreLock(this.path, () => {
      const prior = this.read();
      if (prior.digest !== this.digest) throw new Error('Codex delivery identity changed.');
      this.save({ ...prior, phase: 'accepted', turnId });
    });
  }

  private read(): Record { return Receipt.parse(JSON.parse(readFileSync(this.path, 'utf8'))); }
  private save(record: Record): void {
    writePrivateFile(this.path, JSON.stringify(record) + '\n');
    for (const path of [this.path, ...(process.platform === 'win32' ? [] : [dirname(this.path)])]) {
      const fd = openSync(path, 'r');
      try { fsyncSync(fd); } finally { closeSync(fd); }
    }
  }
}
