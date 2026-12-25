import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { SessionInfo } from '../../../../../../../../packages/protocol/schema';
import { claudeCapabilityUsage, createClaudeCapabilityCollector } from '../../activity';
import { claudeLogPathBySession } from '../../shared';
import { unlistedClaudeUsage } from '..';

const at = Date.now() - 60_000;
const call = (id: string, padding = '') => [
  { type: 'assistant', timestamp: new Date(at).toISOString(), message: { role: 'assistant',
    content: [{ type: 'tool_use', id, name: 'mcp__files__read', input: { path: `Файл ${id}${padding}` } }] } },
  { type: 'user', timestamp: new Date(at + 1_000).toISOString(), message: { role: 'user',
    content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } },
].map(row => JSON.stringify(row)).join('\n') + '\n';

test('an unlisted chat gives the same usage as its lines read whole, once for each version of its file', t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-unlisted-')), path = join(root, 'older-chat.jsonl');
  t.after(() => { claudeLogPathBySession.delete('older-chat'); rmSync(root, { recursive: true, force: true }); });
  // Longer than one piece, with rows across its edges.
  let text = '';
  for (let n = 0; n < 40; n += 1) text += call(`call-${n}`, 'ж'.repeat(30_000));
  writeFileSync(path, text);
  const session = { sessionId: 'older-chat', agent: 'claude', state: 'idle', cwd: root, startedAt: at, lastActivityAt: at,
    tokensSession: 0, tokensLastTurn: 0 } as SessionInfo;
  let collectors = 0;
  const collect = () => { collectors += 1; return createClaudeCapabilityCollector(() => session, session.sessionId); };
  const first = unlistedClaudeUsage(path, collect);
  assert.deepEqual(first, claudeCapabilityUsage(session, text.split('\n')));
  assert.equal(first?.length, 40);
  assert.equal(unlistedClaudeUsage(path, collect), first, 'the same list for the same file');
  assert.equal(collectors, 1);
  appendFileSync(path, call('call-last'));
  assert.equal(unlistedClaudeUsage(path, collect)?.length, 41);
  assert.equal(collectors, 2);
  claudeLogPathBySession.set(session.sessionId, path);
  assert.equal(claudeCapabilityUsage(session).length, 41, 'the usage of the catalog takes this way');
  rmSync(path);
  assert.equal(unlistedClaudeUsage(path, collect), undefined);
});
