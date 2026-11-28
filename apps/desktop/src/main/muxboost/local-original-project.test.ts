import {RunIdentityStore} from '../../../../../packages/run-identity/src/index.mjs';
/** FILE-009 C5/C6: real project-backed disk stores and registered MAIN ingress.
 * Readiness/inference and the native Save chooser are synthetic; no model runs. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {addProject,addConversation,blankRegistry,updateConversation,validateRegistry,type ProjectRegistry} from '@muse-code-desktop/domain/projects';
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
const fixtures=join(evidence,'local-original-project-fixtures');mkdirSync(fixtures,{recursive:true});
const sha=(v:Uint8Array|string)=>createHash('sha256').update(v).digest('hex');
const json=(path:string,value:unknown)=>writeFileSync(path,JSON.stringify(value,null,2));
function replace(target:object,key:string,value:unknown){const old=Object.getOwnPropertyDescriptor(target,key);Object.defineProperty(target,key,{value,writable:true,configurable:true});return()=>{if(old)Object.defineProperty(target,key,old);else Reflect.deleteProperty(target,key);};}

let nativeDestination='',nativeDialogs=0;
let nativeActions:Promise<typeof import('../message-file-actions.js')>|undefined;
function actions(){
 return nativeActions??=(async()=>{
  const electron={BrowserWindow:{fromWebContents:()=>({})},dialog:{showSaveDialog:async()=>{nativeDialogs++;return{canceled:false,filePath:nativeDestination};}},shell:{},clipboard:{}};
  const req=createRequire(resolve('package.json')),Module=req('node:module'),prior=Module._load;
  try{Module._load=function(name:string,...args:any[]){return name==='electron'?electron:prior.call(this,name,...args);};return await import('../message-file-actions.js');}
  finally{Module._load=prior;}
 })();
}

async function harness(existing?:string){
 const root=existing??mkdtempSync(join(fixtures,'case-')),local=join(root,'appdata'),chatRoot=join(local,'MuxCode','MuxBoost'),registryPath=join(root,'registry.json');
 mkdirSync(local,{recursive:true});
 const oldLocal=process.env.LOCALAPPDATA;process.env.LOCALAPPDATA=local;
 if(!existing){
  const projectA=join(root,'project-a'),projectB=join(root,'project-b');mkdirSync(projectA);mkdirSync(projectB);
  const pa=addProject(blankRegistry(),projectA,'Synthetic project A'),pb=addProject(pa.registry,projectB,'Synthetic project B');
  const aa=addConversation(pb.registry,pa.project.id,'Synthetic A'),bb=addConversation(aa.registry,pb.project.id,'Synthetic B');
  json(registryPath,{...bb.registry,conversations:bb.registry.conversations.map(c=>({...c,localBackend:{kind:'muxboost-local',modelId:'high',threadId:c.id}}))});
 }
 // Use the real persisted registry validator, not an unvalidated fixture cast.
 const load=async()=>validateRegistry(JSON.parse(readFileSync(registryPath,'utf8')));
 const save=async(next:ProjectRegistry)=>{json(registryPath,next);};
 const initial=await load(),a=initial.conversations.find(c=>c.title==='Synthetic A')!.id,b=initial.conversations.find(c=>c.title==='Synthetic B')!.id;
 const projectId=initial.conversations.find(c=>c.id===a)!.projectId,otherProjectId=initial.conversations.find(c=>c.id===b)!.projectId;
 assert.ok(initial.projects.some(p=>p.id===projectId));assert.notEqual(projectId,otherProjectId);
 const reads:string[]=[],dispatches:unknown[]=[],projectResolutions:string[]=[],dispatchKinds:unknown[]=[];
 class Store extends AttachmentStore{
  override readVerified(id:string,owner:string,max:number){reads.push('verified:'+id);return super.readVerified(id,owner,max);}
  override readText(id:string,max?:number){reads.push('text:'+id);return super.readText(id,max);}
 }
 const store=new Store();store.init(join(root,'attachments'));
 const handlers=new Map<string,Function>(),frame={},sender:any={id:84,mainFrame:frame,isDestroyed:()=>false,once(){},on(){},send(){}};
 const event={sender,senderFrame:frame},valid=(e:any)=>e?.sender===sender&&e.senderFrame===frame;
 const raw:any={handle:(name:string,handler:Function)=>{assert.equal(handlers.has(name),false);handlers.set(name,handler);}};
 const authority=new TrustedConversationAuthority(load,{choose:async()=>null,chooseMany:async()=>null,confirm:async()=>true,flush:async()=>{},resume(){}},valid,undefined,new RunIdentityStore(join(root,'run-identity')));
 const secure=secureIpc(raw,valid),files=new MessageFiles({load,save,store,commit:work=>registryCommit(secure,'conv:update',work)});
 const destination=(owner:string)=>({providerId:'muxboost-local',sessionId:'local:'+owner,modelId:'high',generation:1});
 const crossFiles:any={has:()=>false,destination:async(owner:string)=>destination(owner),retained:{contextOrigin:async()=>({materials:[],unknown:false}),memoryOrigin:async()=>({materials:[],unknown:false})}};
 const production=await actions();
 const guarded=conversationAuthorityIpc(secure,authority,{load,save,messageFiles:files,crossFiles,fileAction:async(e,r,check)=>production.messageFileAction(files,e,r,check)});
 const restores:Array<()=>void>=[];
 restores.push(replace(MuxBoostService.prototype,'init',async function(this:MuxBoostService){this.preferences={...this.preferences,master:true};}));
 restores.push(replace(MuxBoostService.prototype,'snapshot',async function(this:MuxBoostService){return{entitlement:this.entitlement,preferences:{...this.preferences,master:true},models:{high:{state:'READY',verifiedAt:'synthetic-readiness'}},runtimes:{cpu:true,vulkan:false}};}));
 restores.push(replace(LocalRuntime.prototype,'complete',async function(_id:unknown,_gpu:unknown,messages:unknown[],options:any={}){
  options.signal?.throwIfAborted();const owner=conversationOperation()?.owner;if(!owner)throw Error('MAIN_OPERATION_REQUIRED');
  await finalConversationDispatch(destination(owner),{payload:messages,stateless:true});dispatches.push(messages);dispatchKinds.push({modelId:_id,tools:!!options.tools,schema:!!options.schema,maxTokens:options.maxTokens});options.signal?.throwIfAborted();
  const content='Synthetic local answer.';options.onToken?.(content);return{choices:[{finish_reason:'stop',message:{content}}]};
 }));
 // Same registry-owned project resolver used by main/index.ts; real paths were
 // added above through the domain API, never taken from send arguments.
 const mux=registerMuxBoost(guarded,{registry:{loadRegistry:load,saveRegistry:save},messageFiles:files,isPackaged:false,
  resolveProject:async id=>{const project=(await load()).projects.find(p=>p.id===id);if(!project)throw Error('PROJECT_NOT_AUTHORIZED');projectResolutions.push(id);return project.windowsPath;},emit(){}});
 const call=async(channel:string,...args:any[])=>{const handler=handlers.get(channel);assert.ok(handler,'registered handler '+channel);return handler(event,...args);};
 await call('authority:navigate',a);
 const add=async(owner=a,body='Project-owned original\r\nSecond line: café.\r\n')=>{
  const latest=await load(),row=latest.conversations.find(c=>c.id===owner)!,project=latest.projects.find(p=>p.id===row.projectId)!;
  const source=join(project.windowsPath,randomUUID()+'.txt');writeFileSync(source,body);const d=store.stageFile(source,owner,'project-original.txt');
  await save(updateConversation(latest,owner,{attachments:[...row.attachments,d.id]}));return{d,source};
 };
 const submission=(ids:string[]):LocalOriginalSubmission=>({id:randomUUID(),attachmentIds:ids,authorityEpoch:authority.snapshot(event)!.epoch});
 const ticket=async(ids:string[]):Promise<LocalOriginalSubmission>=>{
  const opened=await call('muxboost:openLocalConversation',a) as LocalThread,cursor=opened.submissionCursor;
  assert.ok(cursor,'guarded MAIN open issues the durable next submission');
  return{id:cursor.nextId,generation:cursor.generation,sequence:cursor.nextSequence,attachmentIds:ids,authorityEpoch:authority.snapshot(event)!.epoch};
 };
 const fileRequest=(messageId:string,id:string,action:'preview'|'save'='preview',owner=a)=>({owner,messageId,id,action,page:1});
 return{root,chatRoot,registryPath,a,b,projectId,otherProjectId,store,files,authority,event,reads,dispatches,dispatchKinds,projectResolutions,load,save,add,submission,ticket,call,fileRequest,
  async close(){await mux.dispose();for(const restore of restores.reverse())restore();if(oldLocal===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=oldLocal;},
 };
}

test('C5 non-null project acceptance, cold guarded reopen, Preview and production Save retain exact original bytes',async()=>{
 const first=await harness();let cold:Awaited<ReturnType<typeof harness>>|undefined,closed=false;
 try{
  const original=await first.add(),s=await first.ticket([original.d.id]);
  const accepted=await first.call('muxboost:sendLocalConversation',first.a,'Say hello.',[],s) as LocalThread;
  const user=accepted.messages.find(m=>m.originalSubmission?.id===s.id)!;
  assert.ok(user);assert.equal(user.originalSubmission!.projectId,first.projectId);assert.equal(user.attachmentReceipts![0].projectId,first.projectId);
  assert.equal(user.originalSubmission!.generation,s.generation);assert.equal(user.originalSubmission!.sequence,s.sequence);
  const binding=first.store.messageLinks(original.d.id,first.a).find(link=>link.messageId===user.id)!.local!;
  assert.equal(binding.generation,s.generation);assert.equal(binding.sequence,s.sequence);
  // A project-backed turn can perform planner and final-answer dispatches.
  // The acceptance count, then zero additional dispatches on reopen/replay,
  // discriminate receipt duplication without assuming projectless routing.
  assert.ok(first.dispatches.length>=1);assert.equal(accepted.messages.filter(m=>m.originalSubmission?.id===s.id).length,1);assert.ok(first.projectResolutions.includes(first.projectId));
  const source=readFileSync(original.source),receipt=user.attachmentReceipts![0];assert.equal(receipt.bytes,source.length);assert.equal(receipt.sha256,sha(source));
  await first.close();closed=true;cold=await harness(first.root);
  const restored=await cold.call('muxboost:openLocalConversation',cold.a) as LocalThread;
  assert.deepEqual(restored.messages.find(m=>m.id===user.id)?.attachmentReceipts,user.attachmentReceipts);
  assert.equal(restored.projectId,first.projectId);assert.equal(cold.dispatches.length,0);
  const replay=await cold.call('muxboost:sendLocalConversation',cold.a,'Say hello.',[],{...s,authorityEpoch:cold.authority.snapshot(cold.event)!.epoch}) as LocalThread;
  assert.equal(replay.messages.filter(m=>m.originalSubmission?.id===s.id).length,1);assert.equal(cold.dispatches.length,0);
  const preview=await cold.call('authority:messageFile',cold.fileRequest(user.id,original.d.id));
  assert.equal(preview.state,'available');assert.equal(preview.text,source.toString('utf8'));
  nativeDestination=join(first.root,'project-original-export.txt');const dialogsBefore=nativeDialogs;
  const saved=await cold.call('authority:messageFile',cold.fileRequest(user.id,original.d.id,'save'));
  assert.equal(saved.saved,true);assert.equal(saved.sha256,receipt.sha256);assert.equal(nativeDialogs,dialogsBefore+1);
  assert.deepEqual(readFileSync(nativeDestination),source);assert.equal(cold.dispatches.length,0);
  json(join(first.root,'C5-project-digests.json'),{projectId:first.projectId,conversationId:first.a,messageId:user.id,submissionId:s.id,submissionGeneration:s.generation,submissionSequence:s.sequence,ticketOrigin:'guarded muxboost:openLocalConversation; MAIN-persisted cursor',source:original.source,export:nativeDestination,
   sourceSha256:sha(source),receiptSha256:receipt.sha256,exportSha256:sha(readFileSync(nativeDestination)),sourceBytes:source.length,receiptBytes:receipt.bytes,exportBytes:readFileSync(nativeDestination).length,
   projectResolutions:first.projectResolutions,initialDispatches:first.dispatches.length,initialDispatchKinds:first.dispatchKinds,coldDispatches:cold.dispatches.length,coldIdentityReplay:'same accepted message; zero inference',preview:'exact UTF-8 original',save:'production messageFileAction via guarded IPC; synthetic native destination'});
 }finally{if(cold)await cold.close();if(!closed)await first.close();}
});

for(const scenario of ['renderer-project-forgery','wrong-durable-project','changed-project-routing','changed-thread-routing','stale-selection','foreign-B-send'] as const){
 test('C6 '+scenario+' is refused before protected reads and leaves B unchanged',async()=>{
  const c=await harness();try{
   const original=await c.add(),other=await c.add(c.b,'B ORIGINAL SENTINEL\r\n'),s=c.submission([original.d.id]);
   const bSidecar=join(c.root,'attachments',other.d.id+'.json'),bPayload=join(c.root,'attachments',JSON.parse(readFileSync(bSidecar,'utf8')).file);
   const bBefore=JSON.stringify((await c.load()).conversations.find(row=>row.id===c.b)),bSideBefore=sha(readFileSync(bSidecar)),bBytesBefore=sha(readFileSync(other.source)),bStoredBefore=sha(readFileSync(bPayload));
   let owner=c.a,submitted:unknown=s;
   if(scenario==='renderer-project-forgery')submitted={...s,projectId:c.otherProjectId};
   if(scenario==='wrong-durable-project')await new LocalChats(c.chatRoot).save({id:c.a,projectId:c.otherProjectId,messages:[]},true);
   if(scenario==='changed-project-routing'){const reg=await c.load();await c.save({...reg,conversations:reg.conversations.map(row=>row.id===c.a?{...row,projectId:c.otherProjectId}:row)});}
   if(scenario==='changed-thread-routing'){const reg=await c.load();await c.save({...reg,conversations:reg.conversations.map(row=>row.id===c.a?{...row,localBackend:{kind:'muxboost-local',modelId:'high',threadId:c.b}}:row)});}
   if(scenario==='stale-selection'){await c.call('authority:navigate',c.b);await c.call('authority:navigate',c.a);}
   if(scenario==='foreign-B-send')owner=c.b;
   const before=c.reads.length;
   await assert.rejects(()=>c.call('muxboost:sendLocalConversation',owner,'Say hello.',[],submitted),/INPUT|OWNERSHIP|AUTHORIZ|AUTHORITY|unreadable|STALE|CONVERSATION_UNKNOWN/);
   assert.equal(c.reads.length,before);assert.equal(c.dispatches.length,0);
   assert.equal(JSON.stringify((await c.load()).conversations.find(row=>row.id===c.b)),bBefore);assert.equal(sha(readFileSync(bSidecar)),bSideBefore);assert.equal(sha(readFileSync(other.source)),bBytesBefore);assert.equal(sha(readFileSync(bPayload)),bStoredBefore);
   // An invalid localBackend row is deliberately filtered by validateRegistry;
   // its persisted pending bytes/metadata must still not be rewritten.
   assert.deepEqual(JSON.parse(readFileSync(c.registryPath,'utf8')).conversations.find((row:any)=>row.id===c.a).attachments,[original.d.id]);
   json(join(c.root,'C6-'+scenario+'.json'),{scenario,projectId:c.projectId,otherProjectId:c.otherProjectId,protectedReads:0,inferences:0,bRegistryUnchanged:true,bSidecarSha256:bSideBefore,bSourceSha256:bBytesBefore,bStoredPayloadSha256:bStoredBefore,originalSha256:original.d.sha256,pendingOriginalPreserved:true});
  }finally{await c.close();}
 });
}

for(const scenario of ['sidecar-project-forgery','sidecar-generation-forgery','sidecar-sequence-forgery','receipt-project-forgery','foreign-B-file-action','revoked-file-action'] as const){
 test('C6 '+scenario+' cannot Preview or Save an accepted project original',async()=>{
  const c=await harness();try{
   const original=await c.add(),other=await c.add(c.b,'B ORIGINAL SENTINEL\r\n'),s=await c.ticket([original.d.id]);
   const accepted=await c.call('muxboost:sendLocalConversation',c.a,'Say hello.',[],s) as LocalThread,user=accepted.messages.find(m=>m.originalSubmission?.id===s.id)!;
   const sidecar=join(c.root,'attachments',original.d.id+'.json'),bSidecar=join(c.root,'attachments',other.d.id+'.json');
   const bPayload=join(c.root,'attachments',JSON.parse(readFileSync(bSidecar,'utf8')).file);
   const sideBefore=readFileSync(sidecar),bBefore=JSON.stringify((await c.load()).conversations.find(row=>row.id===c.b)),bSideBefore=sha(readFileSync(bSidecar)),bStoredBefore=sha(readFileSync(bPayload)),acceptedDispatches=c.dispatches.length;
   if(scenario==='sidecar-project-forgery'){const raw=JSON.parse(sideBefore.toString());raw._messageLinks[0].local.projectId=c.otherProjectId;json(sidecar,raw);}
   if(scenario==='sidecar-generation-forgery'){const raw=JSON.parse(sideBefore.toString());raw._messageLinks[0].local.generation=randomUUID();json(sidecar,raw);}
   if(scenario==='sidecar-sequence-forgery'){const raw=JSON.parse(sideBefore.toString());raw._messageLinks[0].local.sequence=s.sequence!+1;json(sidecar,raw);}
   if(scenario==='receipt-project-forgery'){
    const chats=new LocalChats(c.chatRoot),thread=await chats.load(c.projectId,c.a),message=thread.messages.find(m=>m.id===user.id)!;
    message.originalSubmission!.projectId=c.otherProjectId;message.attachmentReceipts![0].projectId=c.otherProjectId;await chats.save(thread,true);
   }
   let owner=c.a;
   if(scenario==='foreign-B-file-action'){await c.call('authority:navigate',c.b);owner=c.b;}
   if(scenario==='revoked-file-action')await c.call('authority:suspend');
   nativeDestination=join(c.root,'denied-save.txt');writeFileSync(nativeDestination,'UNCHANGED DESTINATION');const targetBefore=sha(readFileSync(nativeDestination)),before=c.reads.length,dialogsBefore=nativeDialogs;
   for(const action of ['preview','save'] as const)await assert.rejects(()=>c.call('authority:messageFile',c.fileRequest(user.id,original.d.id,action,owner)),/AUTHORIZ|STALE|NATIVE_SELECTION_REQUIRED/);
   assert.equal(c.reads.length,before);assert.equal(nativeDialogs,dialogsBefore);assert.equal(sha(readFileSync(nativeDestination)),targetBefore);
   assert.equal(JSON.stringify((await c.load()).conversations.find(row=>row.id===c.b)),bBefore);assert.equal(sha(readFileSync(bSidecar)),bSideBefore);assert.equal(sha(readFileSync(bPayload)),bStoredBefore);assert.equal(c.dispatches.length,acceptedDispatches);
   json(join(c.root,'C6-'+scenario+'.json'),{scenario,projectId:c.projectId,otherProjectId:c.otherProjectId,protectedReadsAfterForgery:0,nativeSaveDialogsAfterForgery:0,bRegistryUnchanged:true,bSidecarSha256:bSideBefore,bStoredPayloadSha256:bStoredBefore,originalSha256:original.d.sha256,unchangedDestinationSha256:targetBefore,originalSidecarSha256:sha(sideBefore)});
  }finally{await c.close();}
 });
}
