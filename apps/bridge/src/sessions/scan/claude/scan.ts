import { finishScan, finishScanCooperatively } from "../../cooperative-scan";
import { withCheckoutObservationCache } from "../../support/repository-checkout";
import {
  claudeChildLogPathsBySession,
  claudeLogPathBySession,
  claudeSummaryCache,
} from "./shared";
import { parseClaudeFileSteps } from "./parse";
import { recentLogsAcross, MAX_FILES, TOKEN_WINDOW_MS, type Scan } from "../../support/common";
import type { SessionInfo } from "../../../../../../packages/protocol/schema";
import type { LineageFact } from "../../../started-by";
import { accountOfTranscript, claudeTranscriptRoots, type AgentAccount } from "../../../agent-accounts";

export function scanClaude(maxFiles = MAX_FILES): Scan {
  return withCheckoutObservationCache(() => finishScan(scanClaudeCatalog(maxFiles)));
}

export function scanClaudeCooperatively(maxFiles = MAX_FILES): Promise<Scan> {
  return withCheckoutObservationCache(() => finishScanCooperatively(scanClaudeCatalog(maxFiles)));
}

function* scanClaudeCatalog(maxFiles: number): Generator<void, Scan> {
  // The default folder, then each extra account's: the newest transcripts of them all.
  const roots = claudeTranscriptRoots();
  const sessions: SessionInfo[] = [];
  let tokensRecent = 0;
  const listed = recentLogsAcross(roots.map(({ root }) => root), 2, maxFiles + 1);
  const files = listed.slice(0, maxFiles);
  const activeFiles = new Set(files);
  const seenSessionIds = new Set<string>();
  const sources: Array<{ sessionId: string; file: string; childPaths: string[] }> = [];
  const lineage: LineageFact[] = [];

  for (const file of files) {
    yield;
    const parsed = yield* parseClaudeFileSteps(file);
    if (!parsed || seenSessionIds.has(parsed.session.sessionId)) continue;
    seenSessionIds.add(parsed.session.sessionId);
    sources.push({ sessionId: parsed.session.sessionId, file, childPaths: parsed.childPaths });
    if (Date.now() - parsed.session.lastActivityAt <= TOKEN_WINDOW_MS) {
      tokensRecent += parsed.tokensSession;
    }
    sessions.push(inAccount(parsed.session, roots.length > 1 ? accountOfTranscript(file, roots) : undefined));
    if (parsed.lineage) lineage.push(parsed.lineage);
  }
  for (const file of claudeSummaryCache.keys()) {
    if (!activeFiles.has(file)) claudeSummaryCache.delete(file);
  }
  claudeLogPathBySession.clear();
  claudeChildLogPathsBySession.clear();
  for (const source of sources) {
    claudeLogPathBySession.set(source.sessionId, source.file);
    claudeChildLogPathsBySession.set(source.sessionId, source.childPaths);
  }
  return { sessions, tokensRecent, sourceLimited: listed.length > maxFiles, lineage };
}

/** A chat whose transcript lies in an extra account's folder says which account it is. */
function inAccount(session: SessionInfo, account: AgentAccount | undefined): SessionInfo {
  return account ? { ...session, account: account.id, accountLabel: account.label } : session;
}
