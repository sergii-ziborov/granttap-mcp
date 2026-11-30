import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync,writeFileSync,utimesSync,existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runtimeUpdateLoop,startRuntimeUpdates } from '../index';
import { runtimeWorkTracker } from '../readiness';
import { trackHttpRuntimeWork } from '../http-readiness';
import express from 'express';
import { setImmediate } from 'node:timers/promises';

test('offline checks back off, idle checks ask the registry hourly, busy minutes reuse the release, and expired own locks are reclaimed',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'granttap-update-loop-'));let callbacks:Array<()=>void>=[],now=20_000_000,calls=0,asked=0,reports=0,idle=false;
  const lock=join(directory,'install.lock');writeFileSync(lock,'');utimesSync(lock,0,0);
  const stop=runtimeUpdateLoop({root:directory,directory,idle:()=>idle,now:()=>now,latest:async()=>{asked++;return {};},
    schedule:((cb:()=>void)=>{callbacks.push(cb);return setTimeout(()=>{},100000);}) as typeof setTimeout,
    report:()=>{reports++;},check:async options=>{calls++;await options.latest!();if(calls<=2)throw Error('offline');return undefined;},activate:()=>{}});
  const tick=async(after=0)=>{now+=after;callbacks.shift()!();await setImmediate();};
  await tick();assert.equal(calls,1);assert.equal(reports,1);assert.equal(existsSync(lock),false);
  await tick(60_000);assert.equal(calls,1,'a failure waits five minutes');
  await tick(4*60_000);assert.equal(calls,2);
  await tick(5*60_000);assert.equal(calls,2,'the second failure waits ten');
  await tick(5*60_000);assert.equal(calls,3);assert.equal(asked,1,'the registry answered; the failures came after it');
  await tick(60_000);assert.equal(calls,4,'busy: looked at again next minute');assert.equal(asked,1,'from the release already known');
  idle=true;await tick(60_000);assert.equal(calls,5);assert.equal(asked,1);
  await tick(30*60_000);assert.equal(calls,5,'idle: nothing more within the hour');
  await tick(30*60_000);assert.equal(calls,6);assert.equal(asked,2);
  stop();callbacks.shift()!();await setImmediate();assert.equal(calls,6);
});
test('work remains busy through errors and pending human decisions',async()=>{
  let pending=true;const work=runtimeWorkTracker(()=>pending);assert.equal(work.idle(),false);pending=false;
  let release!:()=>void;const job=work.run(()=>new Promise<void>(r=>{release=r;}));assert.equal(work.idle(),false);
  release();await job;assert.equal(work.idle(),true);
  await assert.rejects(work.run(async()=>{throw Error('delivery failed');}));assert.equal(work.idle(),true);
});
test('HTTP work drains after finish and close without decrementing twice',async t=>{
  const app=express(),idle=trackHttpRuntimeWork(app);let complete!:()=>void;
  app.get('/',(_req,res)=>{complete=()=>res.end('ok');});
  const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));
  t.after(()=>server.closeAllConnections());t.after(()=>server.close());
  const address=server.address() as {port:number};const response=fetch(`http://127.0.0.1:${address.port}/`);
  while(!complete)await setImmediate();assert.equal(idle(),false);complete();await (await response).text();
  await setImmediate();assert.equal(idle(),true);
});
test('test and development sessions never start automatic downloads',()=>{const stop=startRuntimeUpdates(()=>true);assert.equal(typeof stop,'function');stop();});

test('disabled, local, unowned, and source checkout launchers never download packages',t=>{
  const keys=['GRANTTAP_DISABLE_AUTO_UPDATE','GRANTTAP_LOCAL','NODE_TEST_CONTEXT'];
  const before=Object.fromEntries(keys.map(k=>[k,process.env[k]])),send=process.send;
  t.after(()=>{for(const k of keys)before[k]===undefined?delete process.env[k]:process.env[k]=before[k];process.send=send;});
  delete process.env.NODE_TEST_CONTEXT;process.env.GRANTTAP_DISABLE_AUTO_UPDATE='1';startRuntimeUpdates(()=>true)();
  delete process.env.GRANTTAP_DISABLE_AUTO_UPDATE;process.env.GRANTTAP_LOCAL='1';startRuntimeUpdates(()=>true)();
  delete process.env.GRANTTAP_LOCAL;process.send=undefined;startRuntimeUpdates(()=>true)();
  process.send=(()=>true) as NonNullable<NodeJS.Process['send']>;startRuntimeUpdates(()=>true)();
});
test('the default periodic check handles a normal no-update registry response',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'granttap-update-current-'));
  writeFileSync(join(directory,'package.json'),JSON.stringify({name:'granttap-mcp',version:'0.8.102'}));
  t.mock.method(globalThis,'fetch',async()=>new Response('{}'));
  let tick=()=>{};const stop=runtimeUpdateLoop({root:directory,directory,idle:()=>true,
    schedule:((cb:()=>void)=>{tick=cb;return setTimeout(()=>{},10000);}) as typeof setTimeout});
  tick();await new Promise(r=>setTimeout(r,20));stop();
  assert.equal(existsSync(join(directory,'active.json')),false);
});

test('a check that never finishes is given up, reported, and the next one runs', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'granttap-update-stall-'));
  const callbacks: Array<() => void> = [];
  let now = 30_000_000, calls = 0, stalled = 0, other = 0;
  const stop = runtimeUpdateLoop({ root: directory, directory, idle: () => true, now: () => now, stallMs: 20,
    schedule: ((cb: () => void) => { callbacks.push(cb); return setTimeout(() => {}, 100_000); }) as typeof setTimeout,
    report: wasStalled => { if (wasStalled) stalled++; else other++; },
    // Up to 0.8.216 one such check left a monitor on its version for days, checking nothing more.
    check: async () => { calls++; return calls === 1 ? new Promise<undefined>(() => {}) : undefined; }, activate: () => {} });
  callbacks.shift()!();
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(stalled, 1, 'the monitor log says the check was given up');
  assert.equal(other, 0);
  assert.equal(callbacks.length, 1, 'the loop goes on');
  now += 5 * 60_000; callbacks.shift()!(); await setImmediate();
  assert.equal(calls, 2, 'after the usual five-minute wait the registry is asked again');
  stop();
});
