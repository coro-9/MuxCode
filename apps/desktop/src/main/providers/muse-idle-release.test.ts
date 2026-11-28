import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MuseProvider} from './muse.js';
import type {HostService} from '../host-service.js';
import type {AuthService} from '../auth-service.js';
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return{promise,resolve};};
function fixture(){
  let ids=0,closes=0,ordinaryCloses=0,starts=0,busy=false,closing:Promise<void>|undefined,ready=true;
  const host={awake:async()=>{},withLiveHost:async<T>(work:()=>Promise<T>)=>work(),onSubscriptionUsage:()=>()=>{},getStatus:()=>({state:'ready'}),hasWork:()=>false,stop:async()=>{ordinaryCloses++;},
    openSession:async()=>({id:'ordinary'}),modelCatalog:async()=>({effectiveModelId:'model'})} as unknown as HostService;
  const scoped={hasWork:()=>busy,stop:async()=>{closes++;await closing;ready=false;},
    openSessionWithMcp:async()=>({id:'s'+ ++ids}),resumeSession:async(id:string)=>({id}),
    modelCatalog:async()=>({effectiveModelId:'model'}),selectModel:async()=>({applied:true,effectiveModelId:'model'})} as unknown as HostService;
  const adapter=new MuseProvider(host,{} as AuthService,async p=>p,'fixture',{
    ensure:async()=>{if(!ready){ready=true;starts++;}return scoped;},hosts:()=>[scoped]});
  const signal={toolSurface:{kind:'muse-mcp' as const,mcpServers:{},nativeToolset:[],policyHash:'synthetic-policy'}};
  return{adapter,signal,host,scoped,counts:()=>({closes,ordinaryCloses,starts}),busy:(v:boolean)=>{busy=v;},closing:(p:Promise<void>)=>{closing=p;}};
}
test('only the last released quiescent restricted binding closes after grace; subsequent demand resumes',async(t)=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=fixture(),a=await f.adapter.create('D:/synthetic','model',f.signal),b=await f.adapter.create('D:/synthetic','model',f.signal);
  await f.adapter.release(a.id);assert.equal(f.counts().closes,0);
  await f.adapter.release(b.id);assert.equal(f.counts().closes,0);t.mock.timers.tick(30_000);await new Promise(r=>setImmediate(r));assert.deepEqual(f.counts(),{closes:1,ordinaryCloses:0,starts:0});
  const resumed=await f.adapter.resume(b.id,'D:/synthetic','model',f.signal);assert.equal(resumed.id,b.id);assert.equal(f.counts().starts,1);
});
test('an unsettled turn/approval/operation lease prevents restricted host close',async(t)=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=fixture(),a=await f.adapter.create('D:/synthetic','model',f.signal);f.busy(true);
  await f.adapter.release(a.id);t.mock.timers.tick(30_000);await new Promise(r=>setImmediate(r));assert.equal(f.counts().closes,0);assert.equal(f.counts().ordinaryCloses,0);
});
test('new restricted demand waits for actual close; simultaneous opens retain both bindings',async(t)=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=fixture(),a=await f.adapter.create('D:/synthetic','model',f.signal),gate=deferred();f.closing(gate.promise);
  const release=f.adapter.release(a.id);await release;t.mock.timers.tick(30_000);await Promise.resolve();let opened=false;
  const next=f.adapter.create('D:/synthetic','model',f.signal).then(s=>{opened=true;return s;});
  await new Promise(r=>setImmediate(r));assert.equal(opened,false);gate.resolve();await release;const b=await next;
  const c=await f.adapter.create('D:/synthetic','model',f.signal);await f.adapter.release(b.id);assert.equal(f.counts().closes,1);
  await f.adapter.release(c.id);t.mock.timers.tick(30_000);await new Promise(r=>setImmediate(r));assert.equal(f.counts().closes,2);
});
test('Eco OFF/plain ordinary session release never shuts ordinary Muse down',async()=>{
  const f=fixture();await f.adapter.release('ordinary-id');assert.equal(f.counts().ordinaryCloses,0);assert.equal(f.counts().closes,0);
});
test('enabled Eco helper identity errors propagate before opening a plain session; OFF still opens ordinary Muse',async()=>{
  const f=fixture();let enabled=true;
  f.adapter.configureEcoMcp({isEnabled:async()=>enabled,lease:async()=>({endpoint:'synthetic',token:'00000000-0000-0000-0000-000000000000'}),
    serverScript:()=>{throw Error('ECO_HELPER_IDENTITY_UNAVAILABLE');}});
  await assert.rejects(f.adapter.create('D:/synthetic'),/ECO_HELPER_IDENTITY_UNAVAILABLE/);
  enabled=false;assert.equal((await f.adapter.create('D:/synthetic')).id,'ordinary');assert.equal(f.counts().ordinaryCloses,0);
});
test('rapid scoped reuse cancels idle close and disposal clears the remaining timer',async(t)=>{
  t.mock.timers.enable({apis:['setTimeout']});const f=fixture(),a=await f.adapter.create('D:/synthetic','model',f.signal);
  await f.adapter.release(a.id);const b=await f.adapter.resume(a.id,'D:/synthetic','model',f.signal);
  t.mock.timers.tick(30_000);await new Promise(r=>setImmediate(r));assert.equal(f.counts().closes,0);
  await f.adapter.release(b.id);await f.adapter.dispose();t.mock.timers.tick(30_000);await new Promise(r=>setImmediate(r));assert.equal(f.counts().closes,0);
});
