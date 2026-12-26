import assert from 'node:assert/strict';
import test from 'node:test';
import { appendFileSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActivityEntry } from '../../../../../../../../packages/protocol/schema';
import { keptChildEntries } from '../kept-entries';

test('a quiet subagent is read once, a writing or renamed one again', t => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-kept-child-'));
  t.after(() => rmSync(root, { recursive: true }));
  const path = join(root, 'agent-a.jsonl');
  writeFileSync(path, 'one\n');
  let reads = 0, name = 'First';
  const rows: ActivityEntry[] = [{ id: 'row', kind: 'message', text: 'Done', createdAt: 1 }];
  const read = (now: number) => keptChildEntries(path, () => name, () => { reads++; return { threadId: 'a', entries: rows }; }, now);
  const later = Date.now() + 10 * 60_000;

  read(Date.now()); read(Date.now());
  assert.equal(reads, 2, 'a file that has just been written is read each time');
  assert.deepEqual(read(later), rows); assert.deepEqual(read(later), rows);
  assert.equal(reads, 3, 'a quiet file is read once');
  name = 'Second'; read(later);
  assert.equal(reads, 4, 'another name is shown');
  appendFileSync(path, 'two\n'); utimesSync(path, new Date(), new Date());
  read(later);
  assert.equal(reads, 5, 'a file that grew is read again');
  assert.deepEqual(keptChildEntries(join(root, 'missing'), () => '', () => undefined, later), []);
});
