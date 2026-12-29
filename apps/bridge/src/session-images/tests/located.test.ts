import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { SessionInfo } from '../../../../../packages/protocol/schema';
import { createLocatedImages } from '../located';

test('later pieces of a found picture come from its file, until a minute passes or the file is gone', t => {
  const workspace = mkdtempSync(join(tmpdir(), 'granttap-located-picture-'));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const bytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(150_000, 7)]);
  const path = join(workspace, 'result.png');
  writeFileSync(path, bytes);
  let now = 1_000;
  const pictures = createLocatedImages(() => now);
  const session: SessionInfo = { sessionId: 'chat', agent: 'codex', state: 'idle', startedAt: 1,
    lastActivityAt: 1, tokensSession: 0, tokensLastTurn: 0 };
  const image = { id: 'reply:image:1', name: 'result.png', markdown: '', path };
  assert.equal(pictures.chunk('chat', image.id, 0), undefined);
  pictures.remember(session, image.id, { workspace, image });
  const pieces = [0, 65_536, 131_072].map(offset => Buffer.from(pictures.chunk('chat', image.id, offset)!.data_base64, 'base64'));
  assert.deepEqual(Buffer.concat(pieces), bytes);
  assert.equal(pictures.chunk('another-chat', image.id, 0), undefined);
  now += 61_000;
  assert.equal(pictures.chunk('chat', image.id, 0), undefined);
  pictures.remember(session, image.id, { workspace: join(workspace, 'elsewhere'), image });
  assert.equal(pictures.chunk('chat', image.id, 0), undefined, 'A picture outside the workspace is still refused');
  pictures.remember(session, image.id, { workspace, image });
  rmSync(path);
  assert.equal(pictures.chunk('chat', image.id, 0), undefined);
});
