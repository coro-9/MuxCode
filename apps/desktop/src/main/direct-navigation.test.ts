import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TrustedConversationAuthority,type NativeAuthoritySurface} from './trusted-conversation-authority.js';

function fixture(){
 let registry:any={projects:[{id:'p'},{id:'q'}],conversations:[{id:'a',projectId:'p'},{id:'b',projectId:'q'}],drafts:{}};
 const frame={},sender={mainFrame:frame,isDestroyed:()=>false},event={sender,senderFrame:frame};
 let flush=async()=>{},choices=0,resumes=0;
 const native:NativeAuthoritySurface={choose:async()=>{choices++;return null;},chooseMany:async()=>null,confirm:async()=>false,flush:()=>flush(),resume:()=>{resumes++;}};
 const authority=new TrustedConversationAuthority(async()=>registry,native,e=>e.sender===sender&&e.senderFrame===sender.mainFrame);
 return{authority,sender,event,setFlush:(f:()=>Promise<void>)=>flush=f,setRegistry:(r:any)=>registry=r,registry:()=>registry,choices:()=>choices,resumes:()=>resumes};
}
const gate=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>resolve=r);return{promise,resolve};};

test('direct navigation flushes A before commit and fences stale disclosures immediately',async()=>{
 const f=fixture(),a=await f.authority.navigate(f.event,'a'),live=f.authority.disclosureGuard(),g=gate(),entered=gate();
 f.setFlush(async()=>{assert.equal(f.authority.current(f.event).conversationId,'a');entered.resolve();await g.promise;});
 const pending=f.authority.navigate(f.event,'b');await entered.promise;
 assert.throws(live,/DISCLOSURE_REVOKED/);assert.equal(f.authority.current(f.event).epoch,a.epoch);
 await assert.rejects(()=>f.authority.navigate(f.event,'a'),/PICKER_BUSY/);
 g.resolve();assert.equal((await pending).conversationId,'b');assert.equal(f.choices(),0);
});
test('failed flush preserves owner and draft-write epoch, but never restores a disclosure grant',async()=>{
 const f=fixture(),a=await f.authority.navigate(f.event,'a'),live=f.authority.disclosureGuard();
 f.setFlush(async()=>{throw Error('FLUSH_FAILED');});await assert.rejects(()=>f.authority.navigate(f.event,'b'),/FLUSH_FAILED/);
 assert.equal(f.authority.current(f.event).epoch,a.epoch);assert.throws(live,/DISCLOSURE_REVOKED/);
 f.setFlush(async()=>{});assert.equal((await f.authority.navigate(f.event,'b')).conversationId,'b');assert.equal(f.resumes(),3);
});
test('short mutations drain and the target is re-resolved against the latest registry',async()=>{
 const f=fixture();await f.authority.navigate(f.event,'a');const done=f.authority.operation(),g=gate();
 f.setFlush(async()=>{g.resolve();});let settled=false;const pending=f.authority.navigate(f.event,'b').then(v=>{settled=true;return v;});await g.promise;await new Promise(r=>setImmediate(r));
 assert.equal(settled,false);f.setRegistry({...f.registry(),conversations:[{id:'a',projectId:'p'},{id:'b',projectId:'p'}]});done();assert.equal((await pending).projectId,'p');
});
test('removed target and changed frame during flush cannot commit navigation',async()=>{
 for(const attack of ['removed','frame']){const f=fixture(),a=await f.authority.navigate(f.event,'a');
  f.setFlush(async()=>{if(attack==='removed')f.setRegistry({...f.registry(),conversations:[{id:'a',projectId:'p'}]});else f.sender.mainFrame={};});
  await assert.rejects(()=>f.authority.navigate(f.event,'b'),attack==='removed'?/CONVERSATION_UNKNOWN/:/IPC_SENDER|EPOCH_STALE/);
  if(attack==='removed')assert.equal(f.authority.current(f.event).epoch,a.epoch);
 }
});
