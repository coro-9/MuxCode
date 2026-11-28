/** FILE-009 continuation B: real task-owned original bytes, sidecars, registry
 * and LocalChats. Readiness/inference are synthetic; no model or user profile. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {addConversation,blankRegistry,deleteConversation,updateConversation,type ProjectRegistry} from '@muse-code-desktop/domain/projects';
import {AttachmentStore,type MessageFileLink} from '../attachments.js';
import {MessageFiles} from '../message-files.js';
import {withConversationOperation,finalConversationDispatch} from '../conversation-operation.js';
import {MainLocalChat} from './main-chat.js';
import {MuxBoostService} from './service.js';
import type {LocalThread,LocalOriginalSubmission} from '../../muxboost/contracts.js';

const base=resolve(process.env.MUXCODE_QA_EVIDENCE??join(tmpdir(),'muxcode-local-original-tests'));
const fixtures=join(base,'local-original-lifecycle-fixtures');mkdirSync(fixtures,{recursive:true});
const sha=(v:string|Uint8Array)=>createHash('sha256').update(v).digest('hex');
const json=(p:string,v:unknown)=>writeFileSync(p,JSON.stringify(v,null,2));
const oldAt=new Date(Date.now()-40*24*60*60*1000).toISOString();

async function fixture(existing?:string){
 const root=existing??mkdtempSync(join(fixtures,'case-')),storeRoot=join(root,'attachments'),chatRoot=join(root,'local'),registryPath=join(root,'registry.json');
 if(!existing){const first=addConversation(blankRegistry(),'no-project','Synthetic A'),second=addConversation(first.registry,'no-project','Synthetic B');
  json(registryPath,{...second.registry,conversations:second.registry.conversations.map(c=>({...c,projectId:'muxboost-no-project',localBackend:{kind:'muxboost-local',modelId:'high',threadId:c.id}}))});
 }
 const load=async()=>JSON.parse(readFileSync(registryPath,'utf8')) as ProjectRegistry;
 const save=async(reg:ProjectRegistry)=>json(registryPath,reg),reg=await load(),a=reg.conversations[0]!.id,b=reg.conversations[1]!.id;
 let selected=a,epoch=randomUUID(),inferences=0,reads=0;
 class Store extends AttachmentStore{override readVerified(id:string,owner:string,max:number){reads++;return super.readVerified(id,owner,max);}}
 const store=new Store();store.init(storeRoot);let tail:Promise<unknown>=Promise.resolve();
 const commit=<T>(work:()=>Promise<T>)=>{const next=tail.then(work);tail=next.catch(()=>{});return next;};
 const service=new MuxBoostService(chatRoot,async()=>{throw Error('PROJECT_NOT_AUTHORIZED');},false);
 service.preferences={...service.preferences,master:true};service.init=async()=>{};
 service.snapshot=async()=>({entitlement:service.entitlement,preferences:service.preferences,models:{high:{state:'READY',verifiedAt:'synthetic'}},runtimes:{cpu:true,vulkan:false}} as any);
 service.runtime.complete=async(_id,_gpu,messages,options={})=>{options.signal?.throwIfAborted();await finalConversationDispatch({providerId:'muxboost-local',sessionId:'local:'+selected,modelId:'high'},{payload:messages,stateless:true});inferences++;return{choices:[{finish_reason:'stop',message:{content:'Synthetic answer.'}}]} as any;};
 const registry={loadRegistry:load,saveRegistry:save},files=new MessageFiles({load,save,store,commit});
 files.bindLocalThreads((project,id)=>service.chats.load(project,id));const chat=new MainLocalChat(service,registry,files);
 const check=(owner=selected,captured=epoch)=>{if(owner!==selected||captured!==epoch)throw Error('CONVERSATION_EPOCH_STALE');};
 const scoped=<T>(owner:string,work:()=>Promise<T>)=>{const captured=epoch;return withConversationOperation({owner,project:null,route:'muxboost:sendLocalConversation',check:()=>check(owner,captured),commit,confirm:async()=>true,dispatch:async()=>check(owner,captured)},work);};
 const open=(owner=a)=>scoped(owner,()=>chat.open(owner));
 const add=async(body='SYNTHETIC ORIGINAL\r\n',owner=a)=>{const source=join(root,randomUUID()+'.txt');writeFileSync(source,body);const d=store.stageFile(source,owner,'original.txt');await save(updateConversation(await load(),owner,{attachments:[...(await load()).conversations.find(c=>c.id===owner)!.attachments,d.id]}));return{d,source,body};};
 const send=async(ids:string[],owner=a)=>{const thread=await open(owner),cursor=thread.submissionCursor;
  const submission:LocalOriginalSubmission={id:cursor?.nextId??randomUUID(),attachmentIds:ids,authorityEpoch:epoch,...(cursor?{generation:cursor.generation,sequence:cursor.nextSequence}:{})};
  const captured=epoch;return scoped(owner,()=>chat.send(owner,'Summarize',[],submission,{owner,projectId:null,epoch:captured,check:()=>check(owner,captured)}));
 };
 const side=(id:string)=>join(storeRoot,id+'.json');
 const backdate=(id:string)=>{const raw=JSON.parse(readFileSync(side(id),'utf8'));raw.createdAt=oldAt;json(side(id),raw);};
 const age=async(owner=a)=>{const thread=await service.chats.load(null,owner);thread.messages.push(...Array.from({length:200},(_,i)=>({id:randomUUID(),role:'assistant' as const,text:'retained '+i,at:new Date().toISOString()})));await service.chats.save(thread,true);return service.chats.load(null,owner);};
 const reconcile=(owner=a)=>scoped(owner,()=>commit(async()=>files.reconcileLocal(await service.chats.load(null,owner),()=>check(owner))));
 return{root,storeRoot,chatRoot,registryPath,a,b,store,files,service,registry,chat,load,save,scoped,open,send,add,side,backdate,age,reconcile,
  navigate:(owner:string)=>{selected=owner;epoch=randomUUID();},check:()=>check(),get reads(){return reads;},get inferences(){return inferences;}};
}

test('C3 aged accepted receipt loses only its proven orphan hold after cold authorized recovery',async()=>{
 const c=await fixture(),original=await c.add(),thread=await c.send([original.d.id]),user=thread.messages.find(m=>m.attachmentReceipts?.some(r=>r.id===original.d.id))!;
 c.backdate(original.d.id);assert.equal(c.store.held(original.d.id),true);assert.equal(c.store.candidates().find(d=>d.id===original.d.id)?.purgeable,false);
 const retained=await fixture(c.root);await retained.open();const exportBytes=await retained.files.access(c.a,user.id,original.d.id,'bytes',1,retained.check);
 assert.equal(sha(exportBytes.bytes!),sha(readFileSync(original.source)),'retained receipt exact bytes survive restart');
 await retained.age();const cold=await fixture(c.root),before=sha(readFileSync(cold.side(original.d.id)));
 // This is the prior implementation's reproducible terminal state: no retained
 // message grants access, yet the durable local link alone defeats all purge.
 assert.equal(cold.store.held(original.d.id),true);assert.equal(cold.store.candidates().find(d=>d.id===original.d.id)?.purgeable,false);
 await assert.rejects(()=>cold.files.access(c.a,user.id,original.d.id,'bytes',1,cold.check),/FILE_NOT_AUTHORIZED/);
 const reads=cold.reads;await cold.open();assert.equal(cold.reads,reads,'reconciliation reads only metadata');
 assert.equal(cold.store.held(original.d.id),false);assert.equal(cold.store.messageLinks(original.d.id,c.a).length,0);
 assert.equal(sha(cold.store.readVerified(original.d.id,c.a,8*1024*1024)),original.d.sha256,'recovery does not delete or reconstruct bytes');
 assert.equal(cold.store.candidates().find(d=>d.id===original.d.id)?.purgeable,true);
 const restarted=await fixture(c.root);assert.equal(restarted.store.held(original.d.id),false);assert.equal(restarted.inferences,0);
 json(join(c.root,'C3-aged-receipt.json'),{source:original.source,sha256:original.d.sha256,messageId:user.id,sidecarBefore:before,sidecarAfter:sha(readFileSync(cold.side(original.d.id))),beforeRecovery:{accessible:false,held:true,purgeable:false},afterRecovery:{held:false,purgeable:true,originalBytesPreserved:true},inferencesAfterRestart:cold.inferences});
 assert.deepEqual(restarted.store.purge([original.d.id]),{purged:1,refused:[]},'only subsequent explicit existing purge removes bytes');
});

for(const fenced of[false,true])test(`C3 ${fenced?'sequenced':'legacy'} preaccept interruption recovers reservation without removing pending draft bytes`,async()=>{
 const c=await fixture(),original=await c.add();
 if(fenced){const initial=await c.service.chats.load(null,c.a);initial.submissionCursor={generation:randomUUID(),nextSequence:1,nextId:randomUUID()};await c.service.chats.save(initial,true);}
 const save=c.service.chats.save.bind(c.service.chats);let saves=0;
 c.service.chats.save=async(...args)=>{if(++saves===2)throw Error('SYNTHETIC_ACCEPTANCE_FAILURE');return save(...args);};
 await assert.rejects(()=>c.send([original.d.id]),/SYNTHETIC_ACCEPTANCE_FAILURE/);assert.equal(c.store.held(original.d.id),true);
 const cold=await fixture(c.root),pending=await cold.service.chats.load(null,c.a);assert.ok(pending.pendingOriginalReservation);assert.equal(pending.messages.length,0);
 const link=cold.store.messageLinks(original.d.id,c.a)[0]!;
 pending.submissionHistory=[{id:link.local!.submissionId,messageId:link.messageId,requestSha256:link.local!.requestSha256}];await cold.service.chats.save(pending,true);
 await assert.rejects(()=>cold.open(),/LOCAL_RESERVATION_UNCERTAIN/);assert.equal(cold.store.held(original.d.id),true,'ambiguous acceptance must not release reservation');
 delete pending.submissionHistory;await cold.service.chats.save(pending,true);
 await cold.open();assert.equal(cold.store.held(original.d.id),false);assert.equal(cold.inferences,0);
 assert.ok((await cold.load()).conversations.find(v=>v.id===c.a)!.attachments.includes(original.d.id));
 assert.equal(sha(cold.store.readVerified(original.d.id,c.a,8*1024*1024)),original.d.sha256);
 const next=await fixture(c.root);assert.equal((await next.service.chats.load(null,c.a)).pendingOriginalReservation,undefined);assert.equal(next.store.held(original.d.id),false);
});

test('C3 unreadable thread, missing thread, registry failure and retained malformed receipt all keep uncertain originals',async()=>{
 const c=await fixture(),original=await c.add();await c.send([original.d.id]);const path=join(c.chatRoot,'conversations','threads',c.a+'.json'),accepted=readFileSync(path),side=readFileSync(c.side(original.d.id));
 const thread=JSON.parse(accepted.toString('utf8'));thread.messages.find((m:any)=>m.attachmentReceipts?.length).attachmentReceipts[0].sha256='0'.repeat(64);json(path,thread);
 await c.open();assert.equal(c.store.held(original.d.id),true);assert.deepEqual(readFileSync(c.side(original.d.id)),side,'retained message identity protects even sanitized invalid receipt');
 writeFileSync(path,'{broken');await assert.rejects(()=>c.open(),/storage is unreadable/);assert.deepEqual(readFileSync(c.side(original.d.id)),side);
 writeFileSync(path,accepted);await c.age();const full=readFileSync(path),partial=JSON.parse(full.toString('utf8'));partial.messages=partial.messages.slice(-20);json(path,partial);
 await c.open();assert.deepEqual(readFileSync(c.side(original.d.id)),side,'short partial transcript with accepted proof is not normal retention evidence');writeFileSync(path,full);
 const preserved=path+'.preserved';renameSync(path,preserved);
 try{await c.open();assert.deepEqual(readFileSync(c.side(original.d.id)),side,'a missing thread cannot prove orphan');}finally{renameSync(preserved,path);}
 const registry=readFileSync(c.registryPath);await c.save(blankRegistry());await assert.rejects(()=>c.open(),/OWNERSHIP/);assert.deepEqual(readFileSync(c.side(original.d.id)),side,'empty-registry fallback cannot imply owner deletion');
 writeFileSync(c.registryPath,registry);await c.open();assert.equal(c.store.held(original.d.id),false,'only restored authoritative evidence permits retirement');
});

test('C4 explicit conversation deletion preserves existing retained-byte policy and never mutates B',async()=>{
 const c=await fixture(),original=await c.add(),foreign=await c.add('B SENTINEL\r\n',c.b);await c.send([original.d.id]);await c.age();
 const sideA=readFileSync(c.side(original.d.id)),sideB=readFileSync(c.side(foreign.d.id)),before=await c.load(),b=JSON.stringify(before.conversations.find(v=>v.id===c.b));
 await c.save(deleteConversation(before,c.a).registry);await assert.rejects(()=>c.open(),/OWNERSHIP/);
 assert.deepEqual(readFileSync(c.side(original.d.id)),sideA);assert.deepEqual(readFileSync(c.side(foreign.d.id)),sideB);assert.equal(c.store.held(original.d.id),true);
 assert.equal(JSON.stringify((await c.load()).conversations.find(v=>v.id===c.b)),b);
 assert.equal(sha(c.store.readVerified(original.d.id,c.a,8*1024*1024)),original.d.sha256);
 assert.equal(c.store.purge([original.d.id]).purged,0,'deletion of navigation/history is not consent to delete retained originals');
 await assert.rejects(()=>c.files.access(c.a,randomUUID(),original.d.id,'bytes',1,c.check),/FILE_NOT_AUTHORIZED/);
});

test('C3/C4 pending references, other usage links, provider retention and transient sharing survive A reconciliation',async()=>{
 const c=await fixture(),original=await c.add(),foreign=await c.add('B FOREIGN BYTES\r\n',c.b);await c.send([original.d.id]);await c.age();c.backdate(original.d.id);
 const foreignSide=readFileSync(c.side(foreign.d.id)),firstLink=c.store.messageLinks(original.d.id,c.a)[0]!,otherId=randomUUID();
 const other:MessageFileLink={...firstLink,runId:otherId,messageId:otherId,local:{...firstLink.local!,submissionId:randomUUID()}};
 c.store.linkMessage(original.d.id,c.a,other);const provider={runId:'provider-run',messageId:'provider-message',direction:'inbound' as const};
 let reg=await c.load();await c.save(updateConversation(reg,c.b,{attachments:[...reg.conversations.find(v=>v.id===c.b)!.attachments,original.d.id]}));
 assert.equal((await c.reconcile()).released,0,'even inconsistent foreign pending reference is a keep signal');
 reg=await c.load();await c.save(updateConversation(reg,c.b,{attachments:[foreign.d.id]}));
 assert.equal((await c.reconcile()).released,1);assert.deepEqual(c.store.messageLinks(original.d.id,c.a),[other]);assert.equal(c.store.held(original.d.id),true);
 c.store.releaseLocalReservation(original.d.id,c.a,other.messageId,other.local!.submissionId);
 const release=c.store.hold([original.d.id],c.a);assert.equal(c.store.held(original.d.id),true);assert.equal(c.store.purge([original.d.id]).purged,0);release();
 c.store.linkMessage(original.d.id,c.a,provider);c.store.recordSent(original.d.id,provider.runId);assert.equal(c.store.candidates().find(d=>d.id===original.d.id)?.purgeable,false);assert.equal(c.store.purge([original.d.id]).purged,0);
 assert.deepEqual(readFileSync(c.side(foreign.d.id)),foreignSide);assert.equal(sha(c.store.readVerified(foreign.d.id,c.b,8*1024*1024)),foreign.d.sha256);
});

test('C3/C4 a provider link before its sent marker conservatively retains the local original hold',async()=>{
 const c=await fixture(),original=await c.add();await c.send([original.d.id]);await c.age();c.backdate(original.d.id);
 c.store.linkMessage(original.d.id,c.a,{runId:'interrupted-provider-run',messageId:'interrupted-provider-message',direction:'inbound'});
 const before=readFileSync(c.side(original.d.id));assert.equal(c.store.describe(original.d.id).sentTurnIds?.length??0,0);
 assert.equal((await c.reconcile()).released,0);assert.deepEqual(readFileSync(c.side(original.d.id)),before);
 assert.equal(c.store.held(original.d.id),true);assert.equal(c.store.candidates().find(d=>d.id===original.d.id)?.purgeable,false);assert.equal(c.store.purge([original.d.id]).purged,0);
});

test('C3 current monotonic proof retires accepted links; future, prior generation and altered provenance stay held',async()=>{
 const c=await fixture(),original=await c.add();const initial=await c.service.chats.load(null,c.a);
 initial.submissionCursor={generation:randomUUID(),nextSequence:1,nextId:randomUUID()};await c.service.chats.save(initial,true);
 await c.send([original.d.id]);await c.age();const thread=await c.service.chats.load(null,c.a),cursor=thread.submissionCursor!,accepted=c.store.messageLinks(original.d.id,c.a)[0]!;
 assert.equal(accepted.local!.generation,cursor.generation);assert.equal(accepted.local!.sequence,cursor.nextSequence-1);
 const extra=(local:Partial<NonNullable<MessageFileLink['local']>>)=>{const messageId=randomUUID();return{...accepted,messageId,runId:messageId,local:{...accepted.local!,submissionId:randomUUID(),...local}};};
 const future=extra({sequence:cursor.nextSequence}),previous=extra({generation:randomUUID()}),changed=extra({sha256:'0'.repeat(64)});
 for(const link of[future,previous,changed])c.store.linkMessage(original.d.id,c.a,link);
 const reads=c.reads;assert.equal((await c.reconcile()).released,1);assert.equal(c.reads,reads);assert.deepEqual(c.store.messageLinks(original.d.id,c.a),[future,previous,changed]);assert.equal(c.store.held(original.d.id),true);
});

test('C3 stale preaccept journal cannot release an aged accepted sequenced original',async()=>{
 const c=await fixture(),original=await c.add(),initial=await c.service.chats.load(null,c.a);
 initial.submissionCursor={generation:randomUUID(),nextSequence:1,nextId:randomUUID()};await c.service.chats.save(initial,true);
 await c.send([original.d.id]);await c.age();const thread=await c.service.chats.load(null,c.a),link=c.store.messageLinks(original.d.id,c.a)[0]!;
 thread.pendingOriginalReservation={messageId:link.messageId,submissionId:link.local!.submissionId,attachmentIds:[original.d.id]};await c.service.chats.save(thread,true);
 const before=readFileSync(c.side(original.d.id));await assert.rejects(()=>c.open(),/LOCAL_RESERVATION_UNCERTAIN/);
 assert.deepEqual(readFileSync(c.side(original.d.id)),before);assert.equal(c.store.held(original.d.id),true);assert.equal(sha(c.store.readVerified(original.d.id,c.a,8*1024*1024)),original.d.sha256);
 const side=c.side(original.d.id),preserved=side+'.preserved';renameSync(side,preserved);
 try{await assert.rejects(()=>c.open(),/LOCAL_RESERVATION_UNCERTAIN/,'missing sidecar cannot erase the durable cursor conflict');}finally{renameSync(preserved,side);}
 assert.deepEqual(readFileSync(side),before);assert.ok((await c.service.chats.load(null,c.a)).pendingOriginalReservation);
});

test('C3 failed authority and sidecar publication retain bytes and retry only proven metadata retirement',async()=>{
 const c=await fixture(),original=await c.add();await c.send([original.d.id]);await c.age();const thread=await c.service.chats.load(null,c.a),side=readFileSync(c.side(original.d.id));
 await assert.rejects(()=>c.files.reconcileLocal(thread,()=>{throw Error('CONVERSATION_EPOCH_STALE');}),/STALE/);assert.deepEqual(readFileSync(c.side(original.d.id)),side);
 const release=c.store.releaseRetiredLocalLink.bind(c.store);c.store.releaseRetiredLocalLink=()=>{throw Error('SYNTHETIC_SIDECAR_WRITE_FAILURE');};
 await assert.rejects(()=>c.open(),/SYNTHETIC_SIDECAR_WRITE_FAILURE/);assert.equal(c.store.held(original.d.id),true);assert.deepEqual(readFileSync(c.side(original.d.id)),side);
 c.store.releaseRetiredLocalLink=release;await c.open();assert.equal(c.store.held(original.d.id),false);assert.equal(sha(c.store.readVerified(original.d.id,c.a,8*1024*1024)),original.d.sha256);
});
