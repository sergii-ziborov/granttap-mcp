import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopNativeAccess } from '../access';
import { installDesktopNativeRoutes } from '../routes';

test('the Mac app with this Mac\'s native grant gets the one-time account grant a pairing QR carries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'granttap-native-grant-'));
  const access = new DesktopNativeAccess(join(root, 'grants.json'));
  let signedIn = true, minted = 0;
  const grant = { v: 1 as const, origin: 'https://granttap.com', grant: 'g'.repeat(43), expiresAt: Date.now() + 900_000,
    machineId: 'mac-1', automatic: false };
  const app = express();
  const http = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => http.once('listening', resolve));
  const origin = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  installDesktopNativeRoutes(app, join(root, 'desktop.sock'), origin, access, async () => ({}) as never,
    async () => { minted++; return signedIn ? grant : null; });
  try {
    const ask = (token?: string) => fetch(`${origin}/desktop/account/grant`, { method: 'POST',
      headers: token ? { authorization: `Bearer ${token}` } : {} });
    assert.equal((await ask()).status, 401);
    assert.equal((await ask('forged')).status, 401);
    assert.equal(minted, 0, 'nothing is minted for a caller without the native grant');
    const token = access.issueVerifiedAccountGrant();
    const answer = await ask(token);
    assert.equal(answer.status, 200);
    assert.equal(answer.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await answer.json(), { account: grant });
    signedIn = false;
    assert.equal((await ask(token)).status, 409, 'a computer without a GrantTap sign-in has nothing to give');
  } finally {
    await new Promise<void>(resolve => http.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});
