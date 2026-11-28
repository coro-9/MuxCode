// Synthetic lifecycle regression. No Windows installation/security acceptance.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { createAutomaticUpdateDriver } from './update-auto.js';
import { registerAutomaticUpdateIpc } from './app-update-ipc.js';
import { updateFixture } from './app-updates.fixture.js';
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
function fixture() {
  const f=updateFixture(); let constructions=0,ready=false;
  const driver=createAutomaticUpdateDriver({controller:()=>{ constructions++; assert.equal(ready,true); return f.controller; },running:()=>ready});
  const handlers=new Map<string,Function>(),events:any[]=[];
  const frame={send:(channel:string,value:unknown)=>events.push({channel,value})};
  const sender=Object.assign(new EventEmitter(),{mainFrame:frame,isDestroyed:()=>false});
  const event:any={sender,senderFrame:frame};
  registerAutomaticUpdateIpc({handle:(name:string,listener:Function)=>{handlers.set(name,listener);}} as any,(e:any)=>e.sender===sender&&e.senderFrame===frame,driver);
  return {f,driver,sender,event,events,constructions:()=>constructions,ready:()=>{ready=true;},
    call:(name:string,...args:unknown[])=>handlers.get('app-update:'+name)!(event,...args)};
}
test('UI opens before readiness without constructing native updater or discovering; navigation preserves one launch pass',async()=>{
  const x=fixture();const first=x.call('open');x.call('status',first.lease);x.sender.emit('did-start-navigation');
  const second=x.call('open');assert.equal(x.constructions(),0);assert.equal(x.f.requests.length,0);
  x.ready();x.driver.begin();x.driver.begin();
  for(let n=0;n<100&&x.driver.presentation().state!=='current';n++)await turn();
  assert.equal(x.constructions(),1);assert.equal(x.f.requests.filter(u=>u.startsWith('https://api.github.com/')).length,1);
  const count=x.f.requests.length;x.call('close',second.lease);const third=x.call('open');
  for(let n=0;n<5;n++){x.call('status',third.lease);x.driver.begin();await turn();}
  assert.equal(x.f.requests.length,count);assert.equal(x.constructions(),1);
  assert.equal(x.f.controller.presentation().state,'restart-awaiting-approval');
  assert.equal(x.driver.presentation().state,'current');
  for(const e of x.events){assert.equal(e.channel,'app-update:changed');assert.ok(!('offerId' in e.value.state));assert.ok(!('restartId' in e.value.state));}
});
test('presentation status performs no fresh authority/native observation and cannot authorize an action',async()=>{
  const x=fixture();x.ready();x.driver.begin();for(let n=0;n<100&&x.driver.presentation().state!=='current';n++)await turn();
  const session=x.call('open'),before=[...x.f.effects];
  x.f.controller.snapshot=()=>{throw Error('display attempted security snapshot');};
  x.f.controller.snapshotAsync=async()=>{throw Error('display attempted async security snapshot');};
  for(let n=0;n<8;n++)assert.equal(x.call('status',session.lease).state,'current');
  assert.throws(()=>x.call('action',session.lease,{kind:'restart',approved:true,token:'invented'}),/AUTOMATIC_ONLY/);
  assert.deepEqual(x.f.effects,before);
});
test('stale leases/frames and closed observers cannot receive or trigger update work',()=>{
  const x=fixture(),first=x.call('open'),second=x.call('open');
  assert.throws(()=>x.call('status',first.lease),/SESSION/);
  const count=x.events.length;x.call('close',second.lease);x.f.controller.invalidate();
  assert.equal(x.events.length,count);assert.equal(x.constructions(),0);
  x.event.senderFrame={};assert.throws(()=>x.call('open'),/REQUEST/);
});
test('one observer cannot mutate another view or a controller authority state',()=>{
  const x=fixture();const seen:any[]=[];
  x.f.controller.subscribe(s=>{(s as any).state='current';throw Error('observer');});
  x.f.controller.subscribe(s=>seen.push(s));x.f.controller.invalidate('test-refusal');
  assert.deepEqual(seen,[{state:'blocked',reason:'test-refusal'}]);assert.equal(x.f.controller.presentation().state,'blocked');
});
