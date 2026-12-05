import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import test from 'node:test';
import { abortProcesses, runProcess } from '..';

// The public spawn() wrapper uses this runtime method, which Node's types do not expose.
const childPrototype = ChildProcess.prototype as ChildProcess & { spawn(options: unknown): number };
const childSpawn = childPrototype.spawn;
const parser = (text: string) => ({ ok: true as const, text });
const resourceError = () => Object.assign(new Error('temporary process limit'), { code: 'EAGAIN' });

test('a resource failure before launch waits and tries the same invocation again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  let attempts = 0;
  t.mock.method(childPrototype, 'spawn', function (this: ChildProcess, ...args: Parameters<typeof childSpawn>) {
    attempts++;
    if (attempts === 1) {
      process.nextTick(() => this.emit('error', resourceError()));
      return 0;
    }
    if (attempts === 2) throw resourceError();
    return childSpawn.apply(this, args);
  });
  const answer = runProcess(process.execPath, ['-e', 'process.stdout.write("once")'], undefined, 60_000, parser);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(attempts, 1);
  t.mock.timers.tick(4_999);
  assert.equal(attempts, 1);
  t.mock.timers.tick(1);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(attempts, 2);
  t.mock.timers.tick(10_000);
  assert.deepEqual(await answer, { ok: true, text: 'once' });
  assert.equal(attempts, 3);
});

test('stopping the original operation cancels its pending retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const mocked = t.mock.method(childPrototype, 'spawn', () => { throw resourceError(); });
  const answer = runProcess(process.execPath, [], undefined, 60_000, parser, undefined, 'resource-wait');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(abortProcesses('resource-wait'), 1);
  assert.match((await answer as { error: string }).error, /paused from the phone/);
  t.mock.timers.tick(60_000);
  assert.equal(mocked.mock.callCount(), 1);
});

test('resource text from a running provider cannot cause a second launch', async t => {
  const mocked = t.mock.method(childPrototype, 'spawn', childSpawn);
  const answer = await runProcess(process.execPath,
    ['-e', 'process.stderr.write("ENOMEM"); process.exit(1)'], undefined, 60_000, parser);
  assert.equal(answer.ok, false);
  assert.equal(mocked.mock.callCount(), 1);
});

test('a missing binary fails immediately without a retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const mocked = t.mock.method(childPrototype, 'spawn', childSpawn);
  const missing = `/granttap-test-missing-provider-${process.pid}`;
  const answer = await runProcess(missing, [], undefined, 60_000, parser);
  assert.equal(answer.ok, false);
  t.mock.timers.tick(60_000);
  assert.equal(mocked.mock.callCount(), 1);
});

test('persistent resource pressure ends with the OS reason after the retry budget', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const mocked = t.mock.method(childPrototype, 'spawn',
    () => { throw Object.assign(new Error('synthetic disk full'), { code: 'ENOSPC' }); });
  const answer = runProcess(process.execPath, [], undefined, 12_000, parser);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(5_000);
  const result = await answer;
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /out of disk space/);
  assert.equal(mocked.mock.callCount(), 2);
});
