import { tmpdir } from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {JsonStore} from '@muse-code-desktop/persistence';
import {PersonalStore,PERSONAL_BLANK,type PersonalData,type PersonalProviderFacts} from './store.js';
import {PersonalFileWatches} from './file-watch.js';

const facts:PersonalProviderFacts={providerId:'muse',providerLabel:'Meta',connectionId:'security-fixture-connection',generation:1,accountId:'security-fixture-account',accountLabel:'Fixture',plan:'test',accessState:'available',provenance:'subscription',reason:null,models:[{modelId:'fixture-model',displayName:'Fixture model'}]};

async function fixture(initial = 'pending') {
  const base=tmpdir();mkdirSync(base,{recursive:true});
  const dir=mkdtempSync(join(base,'watch-security-')),file=join(dir,'status.txt'),storeFile=join(dir,'store.json');
  writeFileSync(file,initial);
  let now=Date.now(),id=0;
  const makeStore=()=>new PersonalStore(new JsonStore<{version:1;data:PersonalData}>(storeFile,{version:1,data:PERSONAL_BLANK}),{now:()=>now,id:()=>`watch-security-${++id}`,providerFacts:async()=>facts});
  const store=makeStore();
  const bot=async(name:string)=>(await store.createBot({requestId:`security-${name}`,name,color:'slate',engine:{kind:'provider',providerId:'muse',modelId:'fixture-model'},permissionPolicy:'ask'})).detail.bot;
  const a=await bot('A'),b=await bot('B');
  return {dir,file,store,a,b,makeStore,now:()=>now,advance:(ms:number)=>{now+=ms;},cleanup:()=>rmSync(dir,{recursive:true,force:true})};
}

const settle=async()=>{await new Promise(r=>setTimeout(r,40));};

test('malformed UTF-8 is surfaced and the failed initial read cannot leave an active content grant',async()=>{
  const f=await fixture();
  writeFileSync(f.file,Buffer.from([0xff,0xfe,0x80]));
  const watches=new PersonalFileWatches({store:f.store,emit:()=>{},runFollowUp:async()=>{assert.fail('malformed source must never reach a provider');}});
  try{
    let createError:unknown;
    try{await watches.create(f.a.id,'Observe this report',f.file,true);}catch(error){createError=error;}
    const saved=(await f.store.detail(f.a.id)).tasks.find(task=>task.type==='watch');
    assert.ok(saved,'the failed attempt must remain visible for the owner to resolve');
    assert.ok(createError instanceof Error || saved.watchGrant?.error,'the initial decode failure must be visible');
    assert.equal(watches.diagnosticStats().activeWatches,0,'an unreadable content grant must not silently keep watching');
    assert.ok(saved.watchGrant?.state==='error'||saved.watchGrant?.state==='revoked'||saved.enabled===false,'the persisted grant must be visibly failed or disabled');
    assert.ok(saved.watchGrant?.error || saved.enabled===false || saved.watchGrant?.state==='revoked');
  }finally{watches.dispose();f.cleanup();}
});

test('an empty completed provider turn settles as failed instead of leaving a running follow-up',async()=>{
  const f=await fixture();
  const watches=new PersonalFileWatches({store:f.store,emit:()=>{},now:f.now,runFollowUp:async(turnId)=>{
    // Model the provider's valid-but-empty completion at the runtime boundary.
    // No assistant message is delivered for this turn.
    await f.store.patchTurn(turnId,turn=>{turn.status='completed';turn.finishedAt=new Date(f.now()).toISOString();});
  }});
  try{
    const task=(await watches.create(f.a.id,'Summarize changes',f.file,true)).tasks[0]!;
    f.advance(90_000);await watches.drainFollowUps();await settle();
    const saved=(await f.store.detail(f.a.id)).tasks.find(item=>item.id===task.id)!;
    assert.equal(saved.watchGrant?.followUp?.outcome,'failed');
    assert.equal(saved.watchGrant?.followUp?.deliveredRevision,null);
  }finally{watches.dispose();f.cleanup();}
});

test('a rejected follow-up settlement does not escape as an unhandled rejection',async()=>{
  const f=await fixture();let calls=0;
  const original=f.store.settleWatchFollowUp.bind(f.store);
  (f.store as unknown as {settleWatchFollowUp:(...args:unknown[])=>Promise<void>}).settleWatchFollowUp=async()=>{throw new Error('synthetic durable-store failure');};
  const unhandled:unknown[]=[];
  const onUnhandled=(reason:unknown)=>unhandled.push(reason);
  process.on('unhandledRejection',onUnhandled);
  const watches=new PersonalFileWatches({store:f.store,emit:()=>{},now:f.now,runFollowUp:async()=>{calls++;throw new Error('synthetic provider failure');}});
  try{
    await watches.create(f.a.id,'Summarize changes',f.file,true);
    f.advance(90_000);await watches.drainFollowUps();await settle();
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.equal(calls,1);
    assert.deepEqual(unhandled,[]);
  }finally{
    process.removeListener('unhandledRejection',onUnhandled);
    (f.store as unknown as {settleWatchFollowUp:PersonalStore['settleWatchFollowUp']}).settleWatchFollowUp=original;
    watches.dispose();f.cleanup();
  }
});

test('a restart marks an interrupted follow-up unknown and never replays its revision',async()=>{
  const f=await fixture();let calls=0,started!:()=>void;
  const didStart=new Promise<void>(resolve=>{started=resolve;});
  const watches=new PersonalFileWatches({store:f.store,emit:()=>{},now:f.now,runFollowUp:async()=>{calls++;started();await new Promise<void>(()=>undefined);}});
  let restarted:PersonalFileWatches|undefined;
  try{
    await watches.create(f.a.id,'Summarize changes',f.file,true);
    f.advance(90_000);await watches.drainFollowUps();await didStart;
    const before=(await f.store.detail(f.a.id)).tasks.find(task=>task.type==='watch')!;
    assert.equal(before.watchGrant?.followUp?.outcome,'running');
    watches.dispose();
    const recovered=f.makeStore();await recovered.load();
    restarted=new PersonalFileWatches({store:recovered,emit:()=>{},now:f.now,runFollowUp:async()=>{calls++;}});
    await restarted.reconcile();await restarted.drainFollowUps();await settle();
    const after=(await recovered.detail(f.a.id)).tasks.find(task=>task.id===before.id)!;
    assert.equal(after.watchGrant?.followUp?.outcome,'unknown');
    assert.equal(after.watchGrant?.followUp?.pending,null);
    assert.equal(calls,1,'the attempted source revision must not be replayed after restart');
  }finally{watches.dispose();restarted?.dispose();f.cleanup();}
});

test('two simultaneous sources fan in to their own bots with no cross-delivery',async()=>{
  const f=await fixture();
  const second=join(f.dir,'second.txt');writeFileSync(second,'private source B');writeFileSync(f.file,'private source A');
  const delivered=new Map<string,string>();
  const watches=new PersonalFileWatches({store:f.store,emit:()=>{},now:f.now,runFollowUp:async(turnId,source)=>{
    await source.validate();
    const turn=f.store.turn(turnId)!;
    assert.ok(turn.watchSource?.revision);
    delivered.set(turn.botId,source.text);
    await f.store.appendAssistant(turn.botId,`Summary: ${source.text}`,turn.id,turn.taskId,null,source.isCurrent);
    await f.store.patchTurn(turnId,item=>{item.status='completed';item.finishedAt=new Date(f.now()).toISOString();});
  }});
  try{
    const taskA=(await watches.create(f.a.id,'Summarize A',f.file,true)).tasks.find(task=>task.botId===f.a.id)!;
    const taskB=(await watches.create(f.b.id,'Summarize B',second,true)).tasks.find(task=>task.botId===f.b.id)!;
    f.advance(90_000);await watches.drainFollowUps();await settle();
    assert.equal(delivered.get(f.a.id),'private source A');
    assert.equal(delivered.get(f.b.id),'private source B');
    const messagesA=(await f.store.detail(f.a.id)).messages.filter(message=>message.role==='assistant');
    const messagesB=(await f.store.detail(f.b.id)).messages.filter(message=>message.role==='assistant');
    assert.ok(messagesA.some(message=>message.text==='Summary: private source A'));
    assert.ok(messagesB.some(message=>message.text==='Summary: private source B'));
    assert.ok(messagesA.every(message=>!message.text.includes('private source B')));
    assert.ok(messagesB.every(message=>!message.text.includes('private source A')));
    assert.ok(taskA.id!==taskB.id);
  }finally{watches.dispose();f.cleanup();}
});
