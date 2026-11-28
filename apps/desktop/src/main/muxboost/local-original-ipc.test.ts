import {RunIdentityStore} from '../../../../../packages/run-identity/src/index.mjs';
/** FILE-009 registered ingress: real MAIN authority, IPC serialization, local
 * service, and disk stores. Native decisions/readiness/inference are synthetic. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {addConversation,blankRegistry,updateConversation,type ProjectRegistry} from '@muse-code-desktop/domain/projects';
import {AttachmentStore} from '../attachments.js';
import {MessageFiles} from '../message-files.js';
import {TrustedConversationAuthority} from '../trusted-conversation-authority.js';
import {conversationAuthorityIpc} from '../trusted-conversation-ipc.js';
import {secureIpc,registryCommit} from '../providers/secure-ipc.js';
import {conversationOperation,finalConversationDispatch} from '../conversation-operation.js';
import {registerMuxBoost} from './ipc.js';
import {MuxBoostService} from './service.js';
import {LocalRuntime} from './runtime.js';
import {LocalChats} from './memory.js';
import type {LocalOriginalSubmission,LocalThread} from '../../muxboost/contracts.js';

const evidence=resolve(process.env.MUXCODE_QA_EVIDENCE??join(tmpdir(),'muxcode-local-original-tests'));
const fixtures=join(evidence,'local-original-ipc-fixtures');mkdirSync(fixtures,{recursive:true});
const sha=(v:Uint8Array|string)=>createHash('sha256').update(v).digest('hex');
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>resolve=r);return{promise,resolve};}
function replace(target:object,key:string,value:unknown){const old=Object.getOwnPropertyDescriptor(target,key);Object.defineProperty(target,key,{value,writable:true,configurable:true});return()=>{if(old)Object.defineProperty(target,key,old);else Reflect.deleteProperty(target,key);};}

async function harness(){
 const root=mkdtempSync(join(fixtures,'case-')),local=join(root,'appdata'),chatRoot=join(local,'MuxCode','MuxBoost'),registryPath=join(root,'registry.json');
 mkdirSync(local,{recursive:true});
 const oldLocal=process.env.LOCALAPPDATA;process.env.LOCALAPPDATA=local;
 const aa=addConversation(blankRegistry(),'no-project','Synthetic A'),bb=addConversation(aa.registry,'no-project','Synthetic B'),a=aa.conversation.id,b=bb.conversation.id;
 let reg:ProjectRegistry={...bb.registry,conversations:bb.registry.conversations.map(c=>({...c,projectId:'muxboost-no-project',localBackend:{kind:'muxboost-local',modelId:'high',threadId:c.id}}))};
 const persist=()=>writeFileSync(registryPath,JSON.stringify(reg,null,2));persist();
 const load=async()=>JSON.parse(readFileSync(registryPath,'utf8')) as ProjectRegistry;
 const save=async(next:ProjectRegistry)=>{reg=next;persist();};
 const reads:string[]=[],dispatches:unknown[]=[],finishes:string[]=[];
 class Store extends AttachmentStore{override readVerified(id:string,owner:string,max:number){reads.push(id);return super.readVerified(id,owner,max);}}
 const store=new Store();store.init(join(root,'attachments'));
 const handlers=new Map<string,Function>(),frame={},sender:any={id:84,mainFrame:frame,isDestroyed:()=>false,once(){},on(){},send(){}};
 const event={sender,senderFrame:frame},valid=(e:any)=>e?.sender===sender&&e.senderFrame===frame;
 const raw:any={handle:(name:string,handler:Function)=>{assert.equal(handlers.has(name),false);handlers.set(name,handler);}};
 const authority=new TrustedConversationAuthority(load,{choose:async()=>null,chooseMany:async()=>null,confirm:async()=>true,flush:async()=>{},resume(){}},valid,undefined,new RunIdentityStore(join(root,'run-identity')));
 const secure=secureIpc(raw,valid),files=new MessageFiles({load,save,store,commit:work=>registryCommit(secure,'conv:update',work)});
 let prepare:((owner:string)=>Promise<any>)|undefined,infer:(()=>Promise<void>)|undefined;
 const destination=(owner:string)=>({providerId:'muxboost-local',sessionId:'local:'+owner,modelId:'high',generation:1});
 const crossFiles:any={has:()=>!!prepare,prepare:async(_e:any,owner:string)=>prepare?.(owner),destination:async(owner:string)=>destination(owner),
  retained:{contextOrigin:async()=>({materials:[],unknown:false}),memoryOrigin:async()=>({materials:[],unknown:false})}};
 const guarded=conversationAuthorityIpc(secure,authority,{load,save,messageFiles:files,crossFiles,
  fileAction:async(_e,r,check)=>files.access(r.owner,r.messageId,r.id,r.action==='save'?'bytes':r.action, r.page,check)});
 const restores:Array<()=>void>=[];
 restores.push(replace(MuxBoostService.prototype,'init',async function(this:MuxBoostService){this.preferences={...this.preferences,master:true};}));
 restores.push(replace(MuxBoostService.prototype,'snapshot',async function(this:MuxBoostService){return{entitlement:this.entitlement,preferences:{...this.preferences,master:true},models:{high:{state:'READY',verifiedAt:'synthetic-readiness'}},runtimes:{cpu:true,vulkan:false}};}));
 restores.push(replace(LocalRuntime.prototype,'complete',async function(_id:unknown,_gpu:unknown,messages:unknown[],options:any={}){
  options.signal?.throwIfAborted();const owner=conversationOperation()?.owner;if(!owner)throw Error('MAIN_OPERATION_REQUIRED');
  await finalConversationDispatch(destination(owner),{payload:messages,stateless:true});dispatches.push(messages);await infer?.();options.signal?.throwIfAborted();
  const content='Synthetic local answer.';options.onToken?.(content);return{choices:[{finish_reason:'stop',message:{content}}]};
 }));
 const mux=registerMuxBoost(guarded,{registry:{loadRegistry:load,saveRegistry:save},messageFiles:files,isPackaged:false,resolveProject:async()=>{throw Error('PROJECT_NOT_AUTHORIZED');},emit(){}});
 const call=async(channel:string,...args:any[])=>{const handler=handlers.get(channel);assert.ok(handler,'registered handler '+channel);return handler(event,...args);};
 await call('authority:navigate',a);
 const add=async(owner=a,body='SYNTHETIC ORIGINAL\r\n')=>{const source=join(root,randomUUID()+'.txt');writeFileSync(source,body);const d=store.stageFile(source,owner,'original.txt');const latest=await load();await save(updateConversation(latest,owner,{attachments:[...latest.conversations.find(c=>c.id===owner)!.attachments,d.id]}));return{d,source};};
 const submission=(ids:string[]):LocalOriginalSubmission=>({id:randomUUID(),attachmentIds:ids,authorityEpoch:authority.snapshot(event)!.epoch});
 return{root,chatRoot,a,b,store,files,authority,event,handlers,reads,dispatches,finishes,load,save,add,submission,call,
  setPrepare:(fn:typeof prepare)=>{prepare=fn;},setInfer:(fn:typeof infer)=>{infer=fn;},
  disclosure:(owner:string)=>({destination:destination(owner),text:'',materials:[],includedMaterials:()=>[],beforeDispatch:async()=>{},check:async()=>{},finish:(outcome:string)=>finishes.push(outcome)}),
  async close(){await mux.dispose();for(const restore of restores.reverse())restore();if(oldLocal===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=oldLocal;},
 };
}

test('F4/F5/F6 guarded local-original ingress and delayed callbacks', {timeout:60_000,concurrency:false},async(t)=>{
 await t.test('renderer fifth argument is replaced by real MAIN owner and epoch',async()=>{
  const c=await harness();try{
   const original=await c.add(),s=c.submission([original.d.id]);
   const thread=await c.call('muxboost:sendLocalConversation',c.a,'Summarize',[],s,{owner:c.b,projectId:'forged',epoch:'forged',check:true,accepted:true}) as LocalThread;
   const user=thread.messages.find(m=>m.originalSubmission?.id===s.id)!;
   assert.equal(user.originalSubmission?.owner,c.a);assert.equal(user.originalSubmission?.authorityEpoch,s.authorityEpoch);assert.equal(user.attachmentReceipts?.[0]?.owner,c.a);
   assert.equal(c.dispatches.length,1);assert.equal(user.attachmentReceipts?.[0]?.sha256,sha(readFileSync(original.source)));
   const wrong={owner:c.b,messageId:user.id,id:original.d.id,action:'save',page:1},before=c.reads.length;
   await assert.rejects(()=>c.call('authority:messageFile',wrong),/AUTHORIZ/);assert.equal(c.reads.length,before);
   await assert.rejects(()=>Promise.resolve(c.handlers.get('muxboost:sendLocalConversation')!({sender:c.event.sender,senderFrame:{}},c.a,'Summarize',[],s)),/IPC_SENDER/);
  }finally{await c.close();}
 });
 await t.test('stale renderer epoch and extra receipt metadata fail before file reads',async()=>{
  const c=await harness();try{
   const original=await c.add(),s=c.submission([original.d.id]);await c.call('authority:navigate',c.b);await c.call('authority:navigate',c.a);
   const before=c.reads.length;
   await assert.rejects(()=>c.call('muxboost:sendLocalConversation',c.a,'Summarize',[],s),/AUTHORITY/);
   await assert.rejects(()=>c.call('muxboost:sendLocalConversation',c.a,'Summarize',[],{...s,authorityEpoch:c.authority.snapshot(c.event)!.epoch,sha256:original.d.sha256}),/INPUT/);
   assert.equal(c.reads.length,before);assert.equal(c.dispatches.length,0);assert.equal((await new LocalChats(c.chatRoot).load(null,c.a)).messages.length,0);
  }finally{await c.close();}
 });
 for(const transition of ['stop','navigate','revoke'] as const)await t.test(`late disclosure fulfillment after public ${transition} cannot read or accept originals`,async()=>{
  const c=await harness();try{
   const original=await c.add(),other=await c.add(c.b,'B SENTINEL\n'),s=c.submission([original.d.id]),entered=deferred(),release=deferred();
   const start=await c.load();await c.save({...start,drafts:{[c.a]:'A NEWER DRAFT',[c.b]:'B DRAFT'}});
   c.setPrepare(async owner=>{entered.resolve();await release.promise;return c.disclosure(owner);});
   const pending=c.call('muxboost:sendLocalConversation',c.a,'Summarize',[],s);
   await Promise.race([entered.promise,pending.then(()=>{throw Error('Expected pending disclosure');})]);
   if(transition==='stop')await c.call('muxboost:stopLocalConversation',c.a);
   else if(transition==='navigate')await c.call('authority:navigate',c.b);
   else await c.call('authority:suspend');
   const before=c.reads.length;release.resolve();await assert.rejects(()=>pending,/DISCLOSURE|STALE|AUTHORIZ/);
   assert.equal(c.reads.length,before);assert.equal(c.dispatches.length,0);assert.equal((await new LocalChats(c.chatRoot).load(null,c.a)).messages.length,0);
   const after=await c.load();assert.deepEqual(after.conversations.find(v=>v.id===c.a)?.attachments,[original.d.id]);assert.deepEqual(after.conversations.find(v=>v.id===c.b)?.attachments,[other.d.id]);assert.equal(after.drafts[c.a],'A NEWER DRAFT');assert.equal(after.drafts[c.b],'B DRAFT');
   assert.equal(sha(c.store.readVerified(original.d.id,c.a,8*1024*1024)),original.d.sha256);assert.equal(sha(c.store.readVerified(other.d.id,c.b,8*1024*1024)),other.d.sha256);
   writeFileSync(join(c.root,'guarded-'+transition+'.json'),JSON.stringify({transition,lateDisclosure:'fulfilled',payloadReadsAfterTransition:0,acceptedMessages:0,inferenceCalls:c.dispatches.length,pendingA:after.conversations.find(v=>v.id===c.a)?.attachments,pendingB:after.conversations.find(v=>v.id===c.b)?.attachments,originalSha256:original.d.sha256,otherSha256:other.d.sha256},null,2));
  }finally{await c.close();}
 });
 await t.test('public local Stop while extraction is pending prevents acceptance and inference',async()=>{
  const c=await harness();try{
   const original=await c.add(),s=c.submission([original.d.id]),entered=deferred(),release=deferred(),extract=c.store.dispatchText.bind(c.store);
   c.store.dispatchText=async id=>{const text=await extract(id);entered.resolve();await release.promise;return text;};
   const pending=c.call('muxboost:sendLocalConversation',c.a,'Summarize',[],s);
   await Promise.race([entered.promise,pending.then(()=>{throw Error('Expected pending extraction');})]);
   await c.call('muxboost:stopLocalConversation',c.a);const before=c.reads.length;release.resolve();
   await assert.rejects(()=>pending,/abort|DISCLOSURE|STALE/i);assert.equal(c.reads.length,before);assert.equal(c.dispatches.length,0);assert.equal((await new LocalChats(c.chatRoot).load(null,c.a)).messages.length,0);
  }finally{await c.close();}
 });
 await t.test('accepted A answer arriving after public navigation cannot write B or stale A completion',async()=>{
  const c=await harness();try{
   const original=await c.add(),other=await c.add(c.b,'B ORIGINAL\n'),s=c.submission([original.d.id]),entered=deferred(),release=deferred();
   c.setInfer(async()=>{entered.resolve();await release.promise;});
   const pending=c.call('muxboost:sendLocalConversation',c.a,'Summarize',[],s);
   await Promise.race([entered.promise,pending.then(()=>{throw Error('Expected pending inference');})]);
   const before=JSON.stringify((await c.load()).conversations.find(v=>v.id===c.b));await c.call('authority:navigate',c.b);release.resolve();
   await assert.rejects(()=>pending,/STALE|DISCLOSURE/);
   assert.equal(JSON.stringify((await c.load()).conversations.find(v=>v.id===c.b)),before);
   const saved=await new LocalChats(c.chatRoot).load(null,c.a);assert.equal(saved.messages.filter(m=>m.role==='user').length,1);assert.equal(saved.messages.some(m=>m.role==='assistant'),false);
   assert.equal(saved.messages[0]?.attachmentReceipts?.[0]?.sha256,original.d.sha256);assert.equal(sha(c.store.readVerified(other.d.id,c.b,8*1024*1024)),other.d.sha256);
  }finally{await c.close();}
 });
});
