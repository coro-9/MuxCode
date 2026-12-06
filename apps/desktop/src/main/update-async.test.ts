// Synthetic scheduling/security regression tests; no installed qualification.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { deriveInstalledUpdateProvisioningAsync } from './update-provisioning.js';
import { updateFixture } from './app-updates.fixture.js';
import { AppUpdateController } from './app-updates.js';
import { UpdateAuthorityReadUnavailable } from './update-authority-read-error.js';
import { registerAppUpdateIpc } from './app-update-ipc.js';
import { createAutomaticUpdateDriver } from './update-auto.js';
const turn=()=>new Promise<void>(r=>setImmediate(r));
function latch(){let release!:()=>void;const wait=new Promise<void>(r=>release=r);return{wait,release};}
function fixture(){
  const f=updateFixture(),state={observations:0,commits:0,revoked:false,before:undefined as undefined|(()=>Promise<void>)};
  const controller=new AppUpdateController({...f.deps,
    clock:()=>{throw Error('unexpected synchronous clock');},
    ledger:{read:()=>{throw Error('unexpected synchronous ledger read');},commit:()=>{throw Error('unexpected synchronous ledger commit');}},
    authorize:()=>{throw Error('unexpected synchronous authorization');},
    asynchronous:{
      async observe(claim){state.observations++;await state.before?.();if(claim&&state.revoked)throw Error('revoked');return{record:f.ledger.read(),now:f.now};},
      async commit(previous,next,current){await turn();if(!current())throw Error('stale');state.commits++;return f.ledger.commit(previous,next);},
      async settleForShutdown(){},
    },
  });
  return{f,state,controller};
}
async function available(x=fixture()){const offered=await x.controller.check(()=>true);assert.equal(offered.state,'verified-available');if(offered.state!=='verified-available')throw Error('fixture');return{...x,offered};}
test('normal async discovery and staging never fall back to synchronous security',async()=>{
  const x=await available();const result=await x.controller.action({kind:'download-install',token:x.offered.offerId,approved:true},()=>true);
  assert.equal(result.state,'restart-awaiting-approval');assert.equal(x.state.commits,1);assert.equal(x.f.requests.length,3);
  assert.equal((await x.controller.snapshotAsync()).state,'restart-awaiting-approval');assert.throws(()=>x.controller.snapshot(),/asynchronous/);
});
test('pending authority observation yields the event loop and revoked generation never fetches',async()=>{
  const x=fixture(),gate=latch();x.state.before=()=>gate.wait;
  const result=x.controller.check(()=>true);await turn();assert.equal(x.state.observations,1);assert.equal(x.f.requests.length,0);
  x.controller.invalidate();gate.release();assert.equal((await result).state,'blocked');assert.equal(x.f.requests.length,0);
});
test('lease loss during download authorization prevents quarantine',async()=>{
  const x=await available(),gate=latch();let current=true;x.state.before=()=>gate.wait;
  const result=x.controller.action({kind:'download-install',token:x.offered.offerId,approved:true},()=>current);
  await turn();current=false;gate.release();assert.equal((await result).state,'blocked');assert.equal(x.f.effects.length,0);assert.equal(x.state.commits,0);
});
test('concurrent use of one offer admits at most one quarantine and never commits stale work',async()=>{
  const x=await available(),gate=latch();x.state.before=()=>gate.wait;
  const action={kind:'download-install' as const,token:x.offered.offerId,approved:true as const};
  const a=x.controller.action(action,()=>true),b=x.controller.action(action,()=>true);await turn();gate.release();await Promise.all([a,b]);
  assert.ok(x.f.effects.filter(v=>v==='quarantine').length<=1);assert.equal(x.state.commits,0);
});
test('expired metadata after asynchronous time observation is refused before artifact transfer',async()=>{
  const x=fixture();x.state.before=async()=>{if(x.state.observations===2)x.f.now=x.f.metadata.expiresAt;};
  assert.equal((await x.controller.check(()=>true)).state,'blocked');assert.equal(x.f.requests.length,2);assert.equal(x.f.effects.length,0);
});
test('revoked claim removes async offer details',async()=>{
  const x=await available();x.state.revoked=true;const state=await x.controller.snapshotAsync();assert.equal(state.state,'blocked');assert.ok(!('version'in state));
});
test('a lost read during local resume or remote discovery opens a fresh session before staging', async () => {
  for (const failedRead of [1, 2, 3, 4]) {
    const initial = fixture(), recovered = fixture();
    initial.f.adapter.resumePrepared = async () => null;
    initial.state.before = async () => {
      if (initial.state.observations === failedRead) throw new UpdateAuthorityReadUnavailable();
    };
    let attempts = 0, retry: (() => void) | undefined;
    const driver = createAutomaticUpdateDriver({
      controller: () => (++attempts === 1 ? initial : recovered).controller, running: () => true,
      scheduleRetry: (work, delay) => { assert.equal(delay, 5000); retry = work; return () => {}; },
    });
    try {
      driver.begin();
      for (let n = 0; n < 100 && !retry; n++) await turn();
      assert.deepEqual(driver.presentation(), { state: 'disabled', reason: 'authority-observation' });
      assert.equal(initial.state.commits, 0);
      assert.deepEqual(initial.f.effects, []);
      assert.ok(retry);
      retry();
      for (let n = 0; n < 100 && !recovered.state.commits; n++) await turn();
      assert.equal(attempts, 2);
      assert.equal(recovered.state.commits, 1);
    } finally { driver.dispose(); }
  }
});
test('invalid evidence is terminal even when its text resembles an unavailable service', async () => {
  const x = fixture();
  x.f.adapter.resumePrepared = async () => null;
  x.state.before = async () => { throw Error('authority-observation'); };
  const state = await x.controller.resumePrepared(() => true);
  assert.deepEqual(state, { state: 'blocked', reason: 'update-resume-rejected' });
  assert.equal(x.f.requests.length, 0);
});
test('stale status rejection cannot invalidate a preparation completed in the same epoch',async()=>{
  const x=await available(),gate=latch();let first=true;
  x.state.before=async()=>{if(first){first=false;await gate.wait;throw Error('obsolete observation');}};
  const status=x.controller.snapshotAsync();await turn();
  const prepared=await x.controller.action({kind:'download-install',token:x.offered.offerId,approved:true},()=>true);
  assert.equal(prepared.state,'restart-awaiting-approval');gate.release();assert.equal((await status).state,'blocked');
  assert.equal((await x.controller.snapshotAsync()).state,'restart-awaiting-approval');assert.equal(x.state.commits,1);
});
function ipc(factory:()=>Promise<AppUpdateController>){
  const handlers=new Map<string,Function>(),sender=Object.assign(new EventEmitter(),{mainFrame:{},isDestroyed:()=>false});
  const event:any={sender,senderFrame:sender.mainFrame};
  registerAppUpdateIpc({handle:(name:string,fn:Function)=>handlers.set(name,fn)} as any,e=>e.sender===sender&&e.senderFrame===sender.mainFrame,factory);
  return{sender,event,handlers};
}
test('navigation while async IPC factory is pending cannot create a lease or start discovery',async()=>{
  const x=fixture(),gate=latch(),h=ipc(async()=>{await gate.wait;return x.controller;});
  const opened=h.handlers.get('app-update:open')!(h.event);await turn();h.sender.emit('did-start-navigation');gate.release();
  await assert.rejects(opened,/UPDATE_SESSION/);assert.equal(x.f.requests.length,0);assert.equal(h.sender.listenerCount('did-start-navigation'),0);
});
test('new open generation wins while old async factory is pending',async()=>{
  const old=fixture(),fresh=fixture(),gate=latch();let first=true;
  const h=ipc(async()=>{if(first){first=false;await gate.wait;return old.controller;}return fresh.controller;});
  const a=h.handlers.get('app-update:open')!(h.event);const b=await h.handlers.get('app-update:open')!(h.event);gate.release();
  await assert.rejects(a,/UPDATE_SESSION/);await turn();assert.equal(old.f.requests.length,0);
  assert.ok(await h.handlers.get('app-update:status')!(h.event,b.lease));h.handlers.get('app-update:close')!(h.event,b.lease);
});
test('disposing automatic driver during async factory cannot start work after shutdown',async()=>{
  const x=fixture(),gate=latch(),driver=createAutomaticUpdateDriver({controller:async()=>{await gate.wait;return x.controller;},running:()=>true});
  driver.begin();driver.dispose();gate.release();await turn();assert.equal(x.state.observations,0);assert.equal(x.f.requests.length,0);assert.equal(driver.exitApplyCommit(),null);
});
test('a missing protected Windows authority disables asynchronous provisioning without contacting the enrolled service',async t=>{
  let calls=0;
  t.mock.method(fs.promises, 'lstat', async () => { throw Object.assign(Error('missing test bridge'), {code:'ENOENT'}); });
  t.mock.method(childProcess,'execFile',(...args: unknown[])=>{
    calls++;
    const complete=args.at(-1) as Function;
    complete(Object.assign(Error('synthetic missing authority'),{code:1}),Buffer.alloc(0),Buffer.alloc(0));
    return {};
  });
  const phases: string[] = [];
  const result=await deriveInstalledUpdateProvisioningAsync({platform:'win32',isPackaged:true,version:'1.0.2',reportPhase: phase => phases.push(phase),
    execPath:'C:\\fixture\\app-1.0.2\\muxcode.exe',powershellExecutable:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',systemRoot:'C:\\Windows'});
  assert.equal(result,null);
  assert.equal(calls,0);
  if(process.platform==='win32')assert.equal(phases.at(-1),'authority-helper-absent');
});
