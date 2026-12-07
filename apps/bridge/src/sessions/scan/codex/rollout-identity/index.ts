import { statSync } from 'node:fs';
import { safeParse } from '../../../support/common';

type Identity = { signature: string; sessionId: string };

function signature(file: string): string {
  const stat = statSync(file, { bigint: true });
  if (!stat.isFile()) throw Error('A rollout must be a regular file');
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function firstMetadata(lines: string[]) {
  for (const line of lines) {
    const row = safeParse(line);
    if (row?.type === 'session_meta') return row;
  }
  return undefined;
}

function isGuardianReview(meta: any): boolean {
  return meta?.thread_source === 'guardian_review' || meta?.source?.subagent?.other === 'guardian'
    || meta?.model === 'codex-auto-review';
}

/** Codex's automatic approval reviewer owns a private rollout, not a Task. */
export function isCodexGuardianRollout(lines: string[]): boolean {
  return isGuardianIdentity(firstMetadata(lines), lines);
}

function isGuardianIdentity(meta: ReturnType<typeof firstMetadata>, lines: string[]): boolean {
  if (isGuardianReview(meta?.payload) || isGuardianReview(meta)) return true;
  return lines.some(line => {
    if (!line.includes('"codex-auto-review"') || !line.includes('"turn_context"')) return false;
    const row = safeParse(line);
    return row?.type === 'turn_context' && (row.payload ?? row).model === 'codex-auto-review';
  });
}

/** Index bounded metadata, never another conversation's large activity window. */
export function createCodexRolloutIdentityLookup(readMetadata: (file: string) => string[]) {
  const cache = new Map<string, Identity>();
  return (sessionId: string, files: string[]): string | undefined => {
    for (const file of files) {
      try {
        const before = signature(file);
        let identity = cache.get(file);
        if (!identity || identity.signature !== before) {
          const lines = readMetadata(file);
          const row = firstMetadata(lines);
          if (signature(file) !== before) { cache.delete(file); continue; }
          const sessionId = isGuardianIdentity(row, lines) ? '' : String(row?.payload?.id ?? row?.id ?? '');
          identity = { signature: before, sessionId };
          cache.delete(file);
          if (cache.size >= 256) cache.delete(cache.keys().next().value!);
          cache.set(file, identity);
        }
        if (identity.sessionId && identity.sessionId === sessionId) return file;
      } catch {
        cache.delete(file);
      }
    }
    return undefined;
  };
}
