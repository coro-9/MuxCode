import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MainInstalledUpdateBarrier } from './installed-update-barrier.js';
import { UpdateWorkAdmission } from './update-work-admission.js';
import { inspectWindowsUpdateRestart } from './windows-update-policy.js';
import { secureIpc } from './providers/secure-ipc.js';

function fixture() {
  const admission = new UpdateWorkAdmission();
  const state = { known:true, running:false, approvalPending:false, pendingSend:false, stopping:false, persistencePending:false };
  let revision = 0, live = true, flushes = 0, quits = 0, resumes = 0;
  let onFlush = async () => {};
  const barrier = new MainInstalledUpdateBarrier({ actionable:()=>live, work:()=>({...state}), dataRevision:()=>revision,
    flush:async()=>{flushes++; await onFlush();}, requestQuit:()=>{quits++;}, resume:()=>{resumes++;} }, admission);
  return { admission, state, barrier, current:()=>live, change:()=>revision++, revoke:()=>{live=false;},
    setFlush:(fn:()=>Promise<void>)=>{onFlush=fn;}, counts:()=>({flushes,quits,resumes}) };
}
async function approve(f:ReturnType<typeof fixture>, commit:()=>void) {
  const lock=await f.barrier.acquire(f.current), before=lock.snapshot(), saved=await lock.flush();
  const checked=inspectWindowsUpdateRestart(before,lock.snapshot(),{requested:true,activityEpoch:before.activityEpoch,dataRevision:before.dataRevision},saved);
  assert.equal(checked.ok,true); f.barrier.requestQuit(commit); lock.release(); return lock;
}
test('synchronous admission tracks both edges, release is idempotent and hold excludes all new work',()=>{
  const a=new UpdateWorkAdmission(),done=a.enter();assert.equal(a.active,1);assert.equal(a.epoch,1);assert.throws(()=>a.hold());
  done();done();assert.equal(a.active,0);assert.equal(a.epoch,2);const release=a.hold();assert.equal(a.tryEnter(),null);assert.throws(()=>a.enter());release();release();assert.ok(a.tryEnter());
});
test('controller finally retains queued quit hold; native dispatch occurs only at Phase B once',async()=>{
  const f=fixture();let installed=0;const lock=await approve(f,()=>installed++);assert.equal(installed,0);assert.equal(f.admission.held,true);
  assert.throws(()=>f.barrier.enterIpc('provider:send'));f.barrier.commitShutdown();f.barrier.commitShutdown();lock.release();assert.equal(installed,1);assert.equal(f.admission.held,true);
});
test('owner generation revoked while Phase A is pending cannot launch a helper',async()=>{
  const f=fixture();let installed=0;await approve(f,()=>installed++);f.revoke();assert.throws(()=>f.barrier.commitShutdown(),/REVOKED/);f.barrier.abort();assert.equal(installed,0);assert.equal(f.admission.held,false);
});
test('Phase A failure clears pending dispatch, restores admission and renderer, never auto-applies',async()=>{
  const f=fixture();let installed=0;await approve(f,()=>installed++);f.barrier.abort();f.barrier.commitShutdown();assert.equal(installed,0);assert.equal(f.admission.held,false);assert.equal(f.counts().resumes,1);
});
test('failed flush returns false, release restores usability',async()=>{
  const f=fixture();f.setFlush(async()=>{throw Error('disk');});const lock=await f.barrier.acquire(f.current);assert.equal(await lock.flush(),false);lock.release();assert.equal(f.admission.held,false);
});
test('work already admitted before first await prevents acquisition',async()=>{
  const f=fixture(),done=f.admission.enter();await assert.rejects(f.barrier.acquire(f.current));done();const lock=await f.barrier.acquire(f.current);lock.release();
});
for(const field of ['known','running','approvalPending','pendingSend','stopping','persistencePending'] as const) {
  test('authoritative '+field+' prevents restart',async()=>{
    const f=fixture();f.state[field]=field!=='known';const lock=await f.barrier.acquire(f.current);assert.throws(()=>f.barrier.requestQuit(()=>{}));lock.release();assert.equal(f.counts().quits,0);
  });
}
test('saved pending draft changes data revision and invalidates consent without blocking writer',async()=>{
  const f=fixture();f.setFlush(async()=>{const done=f.barrier.enterIpc('conv:update');f.change();done();});
  const lock=await f.barrier.acquire(f.current),before=lock.snapshot(),saved=await lock.flush();assert.equal(saved,true);
  assert.equal(inspectWindowsUpdateRestart(before,lock.snapshot(),{requested:true,activityEpoch:before.activityEpoch,dataRevision:before.dataRevision},saved).ok,false);lock.release();
});
test('busy then idle renderer report revokes consent even when final snapshot is idle',async()=>{
  const f=fixture();let installed=0;await approve(f,()=>installed++);
  const enter=f.barrier.enterIpc('work:report');f.state.running=true;enter();const leave=f.barrier.enterIpc('work:report');f.state.running=false;leave();
  assert.throws(()=>f.barrier.commitShutdown(),/CHANGED/);f.barrier.abort();assert.equal(installed,0);
});
test('late registry mutation after approval prevents helper launch',async()=>{
  const f=fixture();let installed=0;await approve(f,()=>installed++);f.change();assert.throws(()=>f.barrier.commitShutdown());f.barrier.abort();assert.equal(installed,0);
});
test('revocation during flush rejects and never queues quit',async()=>{
  const f=fixture();f.setFlush(async()=>{f.revoke();});const lock=await f.barrier.acquire(f.current);await assert.rejects(lock.flush());lock.release();assert.equal(f.counts().quits,0);
});
test('secure IPC waits startup then rechecks admission; failure releases admitted listener',async()=>{
  const f=fixture(),handlers=new Map<string,Function>();let start!:()=>void;
  const waiting=new Promise<void>(r=>start=r);
  const ipc=secureIpc({handle:(name:string,fn:Function)=>handlers.set(name,fn)} as any,()=>true,()=>waiting,f.barrier);
  let ran=false;ipc.handle('provider:send',()=>{ran=true;});const pending=handlers.get('provider:send')!({});
  const lock=await f.barrier.acquire(f.current);start();await assert.rejects(pending,/RESTART_PENDING/);assert.equal(ran,false);lock.release();
  ipc.handle('provider:failure',()=>{throw Error('expected');});await assert.rejects(handlers.get('provider:failure')!({}));assert.equal(f.admission.active,0);
});
