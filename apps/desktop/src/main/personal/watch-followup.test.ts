import { tmpdir } from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {JsonStore} from '@muse-code-desktop/persistence';
import {PersonalStore,PERSONAL_BLANK,type PersonalData,type PersonalProviderFacts} from './store.js';
import {PersonalFileWatches} from './file-watch.js';

const facts:PersonalProviderFacts={providerId:'muse',providerLabel:'Meta',connectionId:'fixture-connection',generation:1,accountId:'fixture-account',accountLabel:'Fixture',plan:'test',accessState:'available',provenance:'subscription',reason:null,models:[{modelId:'fixture-model',displayName:'Fixture model'}]};
async function fixture() {
  const base=tmpdir();mkdirSync(base,{recursive:true});
  const dir=mkdtempSync(join(base,'watch-content-')),file=join(dir,'status.txt'),storeFile=join(dir,'store.json');
  writeFileSync(file,'pending');let now=Date.now(),id=0;
  const makeStore=()=>new PersonalStore(new JsonStore<{version:1;data:PersonalData}>(storeFile,{version:1,data:PERSONAL_BLANK}),{now:()=>now,id:()=>`followup-fixture-${++id}`,providerFacts:async()=>facts});
  const store=makeStore();
  const bot=async(name:string)=>(await store.createBot({requestId:name,name,color:'slate',engine:{kind:'provider',providerId:'muse',modelId:'fixture-model'},permissionPolicy:'ask'})).detail.bot;
  const a=await bot('A'),b=await bot('B');
  return {dir,file,storeFile,store,a,b,makeStore,now:()=>now,advance:(ms:number)=>{now+=ms;},cleanup:()=>rmSync(dir,{recursive:true,force:true})};
}
const settle=async()=>{await new Promise(r=>setTimeout(r,20));};

test('content grant is durable before first dispatch; delay, dedupe, busy coalescing, budget and revoke are bounded',async()=>{
  const f=await fixture();let calls=0;
  const watches=new PersonalFileWatches({store:f.store,emit:()=>{},now:f.now,runFollowUp:async(turnId,source)=>{
    calls++;await source.validate();const turn=f.store.turn(turnId)!;
    assert.equal(turn.botId,f.a.id);assert.equal(turn.source,'task');assert.ok(turn.watchSource?.revision);
    await f.store.appendAssistant(f.a.id,`Fixture summary: ${source.text}`,turn.id,turn.taskId,null,source.isCurrent);
    await f.store.patchTurn(turn.id,t=>{t.status='completed';t.finishedAt=new Date(f.now()).toISOString();});
  }});
  try {
    const detail=await watches.create(f.a.id,'Track reported status only',f.file,true),task=detail.tasks[0]!;
    const registered=(await f.store.committedSnapshot()).tasks[0]!.watchGrant!.followUp!;
    assert.equal(registered.calls,0);assert.ok(registered.pending);assert.equal(registered.maxCalls,3);
    await watches.drainFollowUps();assert.equal(calls,0);
    f.advance(90_000);await watches.drainFollowUps();await settle();assert.equal(calls,1);
    await watches.reconcile();await watches.drainFollowUps();assert.equal(calls,1,'unchanged content does not infer');
    writeFileSync(f.file,'pending');await watches.reconcile();await watches.drainFollowUps();assert.equal(calls,1,'same bytes with new metadata dedupe');
    const {turn:user}=await f.store.beginTurn({botId:f.a.id,text:'ordinary user turn',clientRequestId:'busy-turn',source:'chat'});
    writeFileSync(f.file,'running');await watches.reconcile();await watches.drainFollowUps();assert.equal(calls,1,'busy user turn is not replaced');
    await f.store.patchTurn(user.id,t=>{t.status='completed';t.finishedAt=new Date(f.now()).toISOString();});
    await watches.drainFollowUps();await settle();assert.equal(calls,2);
    writeFileSync(f.file,'completed');await watches.reconcile();await watches.drainFollowUps();await settle();assert.equal(calls,3);
    assert.equal((await f.store.detail(f.b.id)).messages.length,0,'no other recipient receives a result');
    writeFileSync(f.file,'new revision beyond budget');await watches.reconcile();await watches.drainFollowUps();assert.equal(calls,3);
    await watches.revoke(f.a.id,task.id);const probes=watches.diagnosticStats().metadataProbes;
    writeFileSync(f.file,'revoked');await watches.reconcile();await watches.drainFollowUps();await settle();assert.equal(calls,3);assert.equal(watches.diagnosticStats().metadataProbes,probes);
  }finally{watches.dispose();f.cleanup();}
});

test('revocation between inference and delivery rejects late output; restart does not repeat unknown revision',async()=>{
  const f=await fixture();let calls=0,release!:()=>void,finished!:Promise<void>;
  const watches=new PersonalFileWatches({store:f.store,emit:()=>{},now:f.now,runFollowUp:(turnId,source)=>{
    calls++;finished=(async()=>{await new Promise<void>(r=>{release=r;});const turn=f.store.turn(turnId)!;await assert.rejects(()=>f.store.appendAssistant(f.a.id,'late unsafe output',turn.id,turn.taskId,null,source.isCurrent));await f.store.patchTurn(turn.id,t=>{t.status='cancelled';t.finishedAt=new Date(f.now()).toISOString();});})();return finished;
  }});
  let restarted:PersonalFileWatches|undefined;
  try{
    const task=(await watches.create(f.a.id,'Observe',f.file,true)).tasks[0]!;f.advance(90_000);await watches.drainFollowUps();await settle();assert.equal(calls,1);
    const running=(await f.store.detail(f.a.id)).tasks[0]!.watchGrant!.followUp!;
    assert.equal(running.outcome,'running');
    await watches.revoke(f.a.id,task.id);
    const revoked=(await f.store.detail(f.a.id)).tasks[0]!;
    assert.equal(revoked.watchGrant!.followUp!.outcome,'unknown','revoke settles before completion barrier or restart');
    assert.equal(revoked.enabled,false);assert.equal(revoked.watchGrant!.path,'');
    const persisted=JSON.parse(readFileSync(f.storeFile,'utf8'));
    assert.equal(persisted.data.tasks[0].watchGrant.followUp.outcome,'unknown','terminal outcome is durably committed');
    const turn=(await f.store.committedSnapshot()).turns.find(t=>t.watchSource)!;
    const stable=readFileSync(f.storeFile,'utf8');
    await watches.revoke(f.a.id,task.id);
    await f.store.settleWatchFollowUp(f.a.id,task.id,task.watchGrant!.grantId,'failed',turn.id);
    await f.store.settleWatchFollowUp(f.a.id,task.id,task.watchGrant!.grantId,'unknown','unrelated-attempt');
    assert.equal(readFileSync(f.storeFile,'utf8'),stable,'repeated revoke/settle do not write or change terminal state');
    assert.equal(await f.store.validateWatchSource(f.a.id,turn.watchSource!),false);
    const probes=watches.diagnosticStats().metadataProbes;
    await watches.reconcile();await watches.drainFollowUps();assert.equal(calls,1);assert.equal(watches.diagnosticStats().metadataProbes,probes);
    release();await finished;await settle();
    assert.equal((await f.store.detail(f.a.id)).tasks[0]!.watchGrant!.followUp!.outcome,'unknown');
    assert.ok(!(await f.store.detail(f.a.id)).messages.some(m=>m.text==='late unsafe output'));
    watches.dispose();const recovered=f.makeStore();await recovered.load();
    restarted=new PersonalFileWatches({store:recovered,emit:()=>{},now:f.now,runFollowUp:async()=>{calls++;}});
    await restarted.reconcile();await restarted.drainFollowUps();assert.equal(calls,1);
  }finally{watches.dispose();restarted?.dispose();f.cleanup();}
});

test('settlement matches the exact attempt, source, bot and grant and preserves delivered or newer pending work',async()=>{
  const f=await fixture();
  const watches=new PersonalFileWatches({store:f.store,emit:()=>{},now:f.now,runFollowUp:async()=>{assert.fail('no dispatch expected');}});
  try {
    const task=(await watches.create(f.a.id,'Observe',f.file,true)).tasks[0]!;
    const grant=task.watchGrant!,follow=grant.followUp!;
    f.advance(90_000);
    const ref={taskId:task.id,grantId:grant.grantId,revision:follow.pending!.revision,botRevision:follow.botRevision,conversationId:follow.conversationId};
    const {turn}=await f.store.beginTurn({botId:f.a.id,text:'fixture',clientRequestId:'attempt-a',source:'task',taskId:task.id,watchSource:ref});
    for(const [botId,grantId,turnId] of [[f.a.id,grant.grantId,'unrelated'],[f.a.id,'stale-grant',turn.id],[f.b.id,grant.grantId,turn.id]]) {
      await f.store.settleWatchFollowUp(botId!,task.id,grantId!,'unknown',turnId);
      assert.equal((await f.store.detail(f.a.id)).tasks[0]!.watchGrant!.followUp!.outcome,'running');
    }
    await f.store.appendAssistant(f.a.id,'delivered',turn.id,task.id,null);
    await f.store.settleWatchFollowUp(f.a.id,task.id,grant.grantId,'unknown',turn.id);
    assert.equal((await f.store.detail(f.a.id)).tasks[0]!.watchGrant!.followUp!.outcome,'delivered');
    await f.store.observeWatchContent(f.a.id,task.id,grant.grantId,'new-revision',()=>true);
    await f.store.settleWatchFollowUp(f.a.id,task.id,grant.grantId,'failed',turn.id);
    assert.equal((await f.store.detail(f.a.id)).tasks[0]!.watchGrant!.followUp!.outcome,'pending');
    await f.store.patchTurn(turn.id,t=>{t.status='completed';});
    const {turn:newer}=await f.store.beginTurn({botId:f.a.id,text:'fixture newer',clientRequestId:'attempt-b',source:'task',taskId:task.id,watchSource:{...ref,revision:'new-revision'}});
    await f.store.settleWatchFollowUp(f.a.id,task.id,grant.grantId,'unknown',turn.id);
    assert.equal((await f.store.detail(f.a.id)).tasks[0]!.watchGrant!.followUp!.outcome,'running','old attempt cannot settle a newer attempt');
    await f.store.settleWatchFollowUp(f.a.id,task.id,grant.grantId,'failed',newer.id);
    assert.equal((await f.store.detail(f.a.id)).tasks[0]!.watchGrant!.followUp!.outcome,'failed');
    await watches.revoke(f.a.id,task.id);
    assert.equal((await f.store.detail(f.a.id)).tasks[0]!.watchGrant!.followUp!.outcome,'failed');
  } finally {watches.dispose();f.cleanup();}
});

test('pause settles a running follow-up immediately, while revoke preserves a delivered result',async()=>{
  const f=await fixture();
  const watches=new PersonalFileWatches({store:f.store,emit:()=>{},now:f.now,runFollowUp:async()=>{assert.fail('no dispatch expected');}});
  try {
    for(const bot of [f.a,f.b]) {
      const task=(await watches.create(bot.id,'Observe',f.file,true)).tasks[0]!,grant=task.watchGrant!,follow=grant.followUp!;
      f.advance(90_000);
      const {turn}=await f.store.beginTurn({botId:bot.id,text:'fixture',clientRequestId:`attempt-${bot.id}`,source:'task',taskId:task.id,watchSource:{taskId:task.id,grantId:grant.grantId,revision:follow.pending!.revision,botRevision:follow.botRevision,conversationId:follow.conversationId}});
      if(bot===f.a){watches.disarm(task.id);await f.store.updateTask({botId:bot.id,taskId:task.id,enabled:false});}
      else {await f.store.appendAssistant(bot.id,'delivered',turn.id,task.id,null);await watches.revoke(bot.id,task.id);}
      assert.equal((await f.store.detail(bot.id)).tasks[0]!.watchGrant!.followUp!.outcome,bot===f.a?'unknown':'delivered');
    }
  } finally {watches.dispose();f.cleanup();}
});

test('the last budgeted attempt settles even if newer content cannot queue another attempt',async()=>{
  const f=await fixture();
  const watches=new PersonalFileWatches({store:f.store,emit:()=>{},now:f.now,runFollowUp:async()=>{assert.fail('controlled store test');}});
  try {
    const task=(await watches.create(f.a.id,'Observe',f.file,true)).tasks[0]!,grant=task.watchGrant!,follow=grant.followUp!;
    f.advance(90_000);
    for(let i=0;i<follow.maxCalls;i++){
      const revision=i===0?follow.pending!.revision:`revision-${i}`;
      if(i)await f.store.observeWatchContent(f.a.id,task.id,grant.grantId,revision,()=>true);
      const {turn}=await f.store.beginTurn({botId:f.a.id,text:'fixture',clientRequestId:`budget-${i}`,source:'task',taskId:task.id,watchSource:{taskId:task.id,grantId:grant.grantId,revision,botRevision:follow.botRevision,conversationId:follow.conversationId}});
      if(i===follow.maxCalls-1){
        await f.store.observeWatchContent(f.a.id,task.id,grant.grantId,'beyond-budget',()=>true);
        const current=(await f.store.detail(f.a.id)).tasks[0]!.watchGrant!.followUp!;
        assert.equal(current.pending,null);assert.equal(current.outcome,'running');
        await assert.rejects(()=>f.store.appendAssistant(f.a.id,'stale',turn.id,task.id,null));
      }
      await f.store.settleWatchFollowUp(f.a.id,task.id,grant.grantId,'unknown',turn.id);
      await f.store.patchTurn(turn.id,t=>{t.status='cancelled';});
      assert.equal((await f.store.detail(f.a.id)).tasks[0]!.watchGrant!.followUp!.outcome,'unknown');
    }
  } finally {watches.dispose();f.cleanup();}
});

test('metadata-only grants never dispatch summaries and expiry stops content access',async()=>{
  const f=await fixture();let calls=0;
  const watches=new PersonalFileWatches({store:f.store,emit:()=>{},now:f.now,runFollowUp:async()=>{calls++;}});
  try{
    await watches.create(f.a.id,'Metadata only',f.file);writeFileSync(f.file,'changed metadata');await watches.reconcile();f.advance(90_000);await watches.drainFollowUps();assert.equal(calls,0);
    const task=(await watches.create(f.b.id,'Content expires',f.file,true)).tasks.find(t=>t.botId===f.b.id)!;
    f.advance(30*60_000);await watches.drainFollowUps();assert.equal(calls,0);
    const saved=(await f.store.detail(f.b.id)).tasks.find(t=>t.id===task.id)!;assert.equal(saved.enabled,false);assert.equal(saved.watchGrant?.followUp?.outcome,'expired');
  }finally{watches.dispose();f.cleanup();}
});

test('bot configuration change disarms content permission and malformed persisted grants fail closed',async()=>{
  const f=await fixture();let calls=0;
  const watches=new PersonalFileWatches({store:f.store,emit:()=>{},now:f.now,runFollowUp:async()=>{calls++;}});
  try{
    await watches.create(f.a.id,'Observe',f.file,true);
    await f.store.updateBot({botId:f.a.id,name:'New configuration'});
    f.advance(90_000);await watches.reconcile();await watches.drainFollowUps();assert.equal(calls,0);
  }finally{watches.dispose();f.cleanup();}
});
