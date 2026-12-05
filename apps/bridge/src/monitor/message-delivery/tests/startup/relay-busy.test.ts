import assert from 'node:assert/strict';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import type { Payload } from '../../../../../../../packages/protocol/schema';
import { handleInboundUserMessage } from '../..';

test('a new task starts even while confirmation and status messages cannot reach the relay', async t => {
  const root = await mkdtemp(join(tmpdir(), 'granttap-busy-relay-'));
  const bin = join(root, 'cursor.cjs'), marker = join(root, 'started');
  await writeFile(bin, `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started');
process.exit(1);
`, { mode: 0o755 });
  const binBefore = process.env.GRANTTAP_CURSOR_AGENT_BIN, configBefore = process.env.GRANTTAP_CONFIG_DIR;
  process.env.GRANTTAP_CURSOR_AGENT_BIN = bin;
  process.env.GRANTTAP_CONFIG_DIR = join(root, 'config');
  t.after(async () => {
    if (binBefore == null) delete process.env.GRANTTAP_CURSOR_AGENT_BIN;
    else process.env.GRANTTAP_CURSOR_AGENT_BIN = binBefore;
    if (configBefore == null) delete process.env.GRANTTAP_CONFIG_DIR;
    else process.env.GRANTTAP_CONFIG_DIR = configBefore;
    await rm(root, { recursive: true, force: true });
  });
  let release = () => {};
  const relayBusy = new Promise<void>(resolve => { release = resolve; });
  const client = { room: 'busy-relay', isConnected: true, send: (payload: Payload) =>
    (payload.type === 'delivery.receipt' && payload.status === 'accepted')
      || (payload.type === 'agent.event' && payload.kind === 'status') ? relayBusy : Promise.resolve() };
  const delivered = handleInboundUserMessage(client as never, { type: 'user.message', agent: 'cursor',
    messageId: 'relay-busy-original', text: 'Synthetic task', createdAt: Date.now() }, async () => {}, 'test-phone');
  try {
    const launched = () => access(marker).then(() => true, () => false);
    for (let attempt = 0; attempt < 100 && !await launched(); attempt++) await setTimeout(20);
    assert.equal(await launched(), true);
  } finally {
    release();
    await delivered;
  }
});
