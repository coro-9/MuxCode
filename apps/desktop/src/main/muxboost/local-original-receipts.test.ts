/** FILE-009: real synthetic bytes and production stores; only readiness and local
 * inference are fixtures. No model process, provider, key, or owner profile is used. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {docx as fixtureDocx} from '../message-files.fixture.cjs';
import {blankRegistry,addConversation,updateConversation,type ProjectRegistry} from '@muse-code-desktop/domain/projects';
import {AttachmentStore,type MessageFileLink} from '../attachments.js';
import {MessageFiles} from '../message-files.js';
import {withConversationOperation,finalConversationDispatch} from '../conversation-operation.js';
import {MainLocalChat,type LocalOriginalAuthority} from './main-chat.js';
import {MuxBoostService} from './service.js';
import {LocalChats} from './memory.js';
import type {LocalThread,LocalOriginalSubmission} from '../../muxboost/contracts.js';

const sha=(v:string|Uint8Array)=>createHash('sha256').update(v).digest('hex');
const evidence=resolve(process.env.MUXCODE_QA_EVIDENCE??join(tmpdir(),'muxcode-local-original-tests'));
const fixtureRoot=join(evidence,'local-original-fixtures');
mkdirSync(fixtureRoot,{recursive:true});
const json=(path:string,value:unknown)=>writeFileSync(path,JSON.stringify(value,null,2));
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>resolve=r);return{promise,resolve};}

async function fixture(existing?:string){
 const root=existing??mkdtempSync(join(fixtureRoot,'case-')),chatRoot=join(root,'local'),storeRoot=join(root,'attachments'),registryPath=join(root,'registry.json');
 mkdirSync(storeRoot,{recursive:true});
 if(!existing){
  const addedA=addConversation(blankRegistry(),'no-project','Synthetic A');
  const addedB=addConversation(addedA.registry,'no-project','Synthetic B');
  const reg={...addedB.registry,conversations:addedB.registry.conversations.map(c=>({...c,projectId:'muxboost-no-project',localBackend:{kind:'muxboost-local' as const,modelId:'high' as const,threadId:c.id}}))};
  json(registryPath,reg);
 }
 const load=async()=>JSON.parse(readFileSync(registryPath,'utf8')) as ProjectRegistry;
 const persist=(reg:ProjectRegistry)=>json(registryPath,reg);
 const reg=await load(),a=reg.conversations[0]!.id,b=reg.conversations[1]!.id;
 let selected=a,epoch=randomUUID(),inferences=0,dispatches=0;
 const reads:Array<{id:string;owner:string}>=[],inputs:string[]=[];
 class CountedStore extends AttachmentStore{override readVerified(id:string,owner:string,max:number){reads.push({id,owner});return super.readVerified(id,owner,max);}}
 const store=new CountedStore();store.init(storeRoot);
 let tail:Promise<unknown>=Promise.resolve();
 const commit=<T>(work:()=>Promise<T>):Promise<T>=>{const next=tail.then(work);tail=next.catch(()=>{});return next;};
 const registry={loadRegistry:load,saveRegistry:async(next:ProjectRegistry)=>persist(next)};
 const service=new MuxBoostService(chatRoot,async()=>{throw Error('PROJECT_NOT_AUTHORIZED');},false);
 service.preferences={...service.preferences,master:true};
 // Represent installed local readiness without reading/downloading model artifacts.
 service.init=async()=>{};
 service.snapshot=async()=>({entitlement:service.entitlement,preferences:service.preferences,models:{high:{state:'READY',verifiedAt:'synthetic-local-fixture'}},runtimes:{cpu:true,vulkan:false}} as any);
 let infer:((signal:AbortSignal|undefined)=>Promise<void>)|undefined;
 service.runtime.complete=async(_id,_gpu,messages,options={})=>{
  options.signal?.throwIfAborted();
  await finalConversationDispatch({providerId:'muxboost-local',sessionId:'local:'+selected,modelId:'high'},{payload:messages,stateless:true});
  inferences++;inputs.push(JSON.stringify(messages));
  await infer?.(options.signal);
  options.signal?.throwIfAborted();
  const content='A synthetic local answer.';
  options.onToken?.(content);
  return{choices:[{finish_reason:'stop',message:{content}}]} as any;
 };
 const files=new MessageFiles({load,save:registry.saveRegistry,store,commit});
 files.bindLocalThreads((project,id)=>service.chats.load(project,id));
 const chat=new MainLocalChat(service,registry,files);
 const check=(owner=selected,captured=epoch)=>{if(selected!==owner||epoch!==captured)throw Error('CONVERSATION_EPOCH_STALE');};
 const scoped=<T>(owner:string,work:()=>Promise<T>)=>{
  const captured=epoch;
  return withConversationOperation({owner,project:null,route:'muxboost:sendLocalConversation',check:()=>check(owner,captured),commit,confirm:async()=>true,dispatch:async()=>{check(owner,captured);dispatches++;}},work);
 };
 const submission=(ids:readonly string[]):LocalOriginalSubmission=>({id:randomUUID(),attachmentIds:ids,authorityEpoch:epoch});
 const authority=(owner=selected):LocalOriginalAuthority=>{const captured=epoch;return{owner,projectId:null,epoch:captured,check:()=>check(owner,captured)};};
 const send=(s:LocalOriginalSubmission,text='Summarize',owner=a)=>scoped(owner,()=>chat.send(owner,text,[],s,authority(owner)));
 const open=(owner=a)=>scoped(owner,()=>chat.open(owner));
 const add=async(body='ALPHA original\r\nBRAVO original\r\n',name='original.txt',owner=a)=>{
  const source=join(root,randomUUID()+'-'+name);writeFileSync(source,body);
  const d=store.stageFile(source,owner,name),latest=await load();
  persist(updateConversation(latest,owner,{attachments:[...latest.conversations.find(c=>c.id===owner)!.attachments,d.id]}));
  return{d,source,body};
 };
 const draft=async(text:string,owner=a)=>{const latest=await load();persist({...latest,drafts:{...latest.drafts,[owner]:text}});};
 const pending=async(owner=a)=>(await load()).conversations.find(c=>c.id===owner)?.attachments??[];
 const bytes=(id:string,owner=a)=>store.readVerified(id,owner,8*1024*1024);
 const payloadPath=(id:string)=>join(storeRoot,JSON.parse(readFileSync(join(storeRoot,id+'.json'),'utf8')).file);
 return{root,chatRoot,storeRoot,registryPath,a,b,store,files,service,chat,registry,load,persist,scoped,submission,authority,send,open,add,draft,pending,bytes,payloadPath,inputs,reads,
  get inferences(){return inferences;},get dispatches(){return dispatches;},get epoch(){return epoch;},get selected(){return selected;},
  infer:(fn:typeof infer)=>{infer=fn;},navigate:(owner:string)=>{selected=owner;epoch=randomUUID();},revoke:()=>{epoch=randomUUID();},
  fileCheck:(owner=a)=>{const captured=epoch;return()=>check(owner,captured);},
 };
}

test('unversioned on-device history survives restart and subsequent MU-1 prompts use only new turns', async () => {
 const c=await fixture();
 const directory=join(c.chatRoot,'conversations','threads');
 mkdirSync(directory,{recursive:true});
 json(join(directory,c.a+'.json'),{id:c.a,projectId:null,messages:[{id:'legacy-response',role:'assistant',text:'SYNTHETIC_PRIVATE_LEGACY',at:'2026-01-01'}]});
 const old=await c.open();
 assert.equal(old.messages[0].localOnlyHistory,'legacy');
 assert.equal(old.messages[0].text,'SYNTHETIC_PRIVATE_LEGACY');
 await c.scoped(c.a,()=>c.chat.send(c.a,'first fresh request'));
 assert.match(c.inputs.join('\n'),/first fresh request/);
 assert.doesNotMatch(c.inputs.join('\n'),/SYNTHETIC_PRIVATE_LEGACY/);
 const reopened=await fixture(c.root);
 await reopened.scoped(c.a,()=>reopened.chat.send(c.a,'second fresh request'));
 assert.match(reopened.inputs.join('\n'),/first fresh request/);
 assert.match(reopened.inputs.join('\n'),/second fresh request/);
 assert.doesNotMatch(reopened.inputs.join('\n'),/SYNTHETIC_PRIVATE_LEGACY/);
 assert.equal((await reopened.open()).messages[0].text,'SYNTHETIC_PRIVATE_LEGACY');
});

test('F1/F2/F3 original acceptance, cold restart and exact original-byte Save use the local transcript',async()=>{
 const c=await fixture(),original=await c.add(),later=await c.add('LATER FILE\n','later.txt');
 await c.draft('Summarize');const s=c.submission([original.d.id]);
 const thread=await c.send(s),user=thread.messages.find(m=>m.originalSubmission?.id===s.id)!;
 assert.equal(user.text,'Summarize');assert.equal(user.role,'user');assert.equal(user.attachmentReceipts?.length,1);
 const r=user.attachmentReceipts![0]!;
 assert.deepEqual({id:r.id,owner:r.owner,conversationId:r.conversationId,projectId:r.projectId,submissionId:r.submissionId,messageId:r.messageId,authorityEpoch:r.authorityEpoch,bytes:r.bytes,sha256:r.sha256,originalName:r.originalName},
  {id:original.d.id,owner:c.a,conversationId:c.a,projectId:null,submissionId:s.id,messageId:user.id,authorityEpoch:s.authorityEpoch,bytes:Buffer.byteLength(original.body),sha256:sha(original.body),originalName:original.d.originalName});
 assert.equal(r.extraction,'text-extracted');assert.ok(c.inputs.some(v=>v.includes('ALPHA original')));
 assert.ok(!user.text.includes('ALPHA original'));assert.equal(thread.messages.at(-1)?.role,'assistant');
 assert.deepEqual(await c.pending(),[later.d.id]);assert.equal((await c.load()).drafts[c.a],'');
 assert.equal((await c.load()).conversations.find(v=>v.id===c.a)!.messages.length,0,'no second transcript');
 const cold=await fixture(c.root),restored=await cold.open();assert.equal(cold.inferences,0);
 assert.deepEqual(restored.messages.find(m=>m.id===user.id)?.attachmentReceipts,user.attachmentReceipts);
 const exported=await cold.files.access(c.a,user.id,r.id,'bytes',1,cold.fileCheck());
 const target=join(c.root,'exported-original.txt');writeFileSync(target,exported.bytes!);
 assert.deepEqual(readFileSync(target),readFileSync(original.source));assert.equal(sha(readFileSync(target)),r.sha256);
 assert.equal((await cold.files.access(c.a,user.id,r.id,'preview',1,cold.fileCheck())).text,original.body);
 json(join(c.root,'F1-F3-digest-evidence.json'),{source:original.source,export:target,sourceSha256:sha(readFileSync(original.source)),receipt:r,exportSha256:sha(readFileSync(target)),restoredMessageId:user.id,inferencesAfterRestart:cold.inferences,scope:'Production access backend; separate test exercises production Save action with synthetic dialog.'});
});

test('F3 production Save action exports original bytes after restart; stale dialog cannot replace its destination',async()=>{
 const c=await fixture(),original=await c.add(),s=c.submission([original.d.id]);
 const thread=await c.send(s),user=thread.messages.find(m=>m.originalSubmission?.id===s.id)!;
 const cold=await fixture(c.root);await cold.open();
 const target=join(c.root,'production-save.txt'),negativeTarget=join(c.root,'stale-save-destination.txt'),parent={},event:any={sender:{}};
 let destination=target;
 let duringDialog:(()=>void)|undefined;
 const electron={BrowserWindow:{fromWebContents:()=>parent},dialog:{showSaveDialog:async()=>{duringDialog?.();return{canceled:false,filePath:destination};}},shell:{},clipboard:{}};
 const req=createRequire(resolve('package.json')),Module=req('node:module'),prior=Module._load;
 let actions:typeof import('../message-file-actions.js');
 try{Module._load=function(name:string,...args:any[]){return name==='electron'?electron:prior.call(this,name,...args);};actions=await import('../message-file-actions.js');}finally{Module._load=prior;}
 const request={owner:c.a,messageId:user.id,id:original.d.id,action:'save' as const,page:1};
 assert.equal((await actions.messageFileAction(cold.files,event,request,cold.fileCheck()) as any).saved,true);
 assert.deepEqual(readFileSync(target),readFileSync(original.source));
 destination=negativeTarget;writeFileSync(negativeTarget,'NEGATIVE DESTINATION SENTINEL');const before=sha(readFileSync(negativeTarget));
 duringDialog=()=>cold.revoke();
 await assert.rejects(()=>actions.messageFileAction(cold.files,event,request,cold.fileCheck()),/STALE/);
 assert.equal(sha(readFileSync(negativeTarget)),before);
 json(join(c.root,'F3-action-evidence.json'),{source:original.source,positiveExport:target,staleDestination:negativeTarget,sourceSha256:sha(readFileSync(original.source)),positiveExportSha256:sha(readFileSync(target)),staleDestinationSha256:sha(readFileSync(negativeTarget)),dialog:'synthetic injected native boundary; production messageFileAction and filesystem writes'});
});

test('F4 foreign owner and forged renderer claims fail before attachment payload access',async()=>{
 const c=await fixture(),original=await c.add(),s=c.submission([original.d.id]);
 c.navigate(c.b);const start=c.reads.length;
 await assert.rejects(()=>c.send({...s,authorityEpoch:c.epoch},'Summarize',c.b),/DENIED/);
 assert.equal(c.reads.length,start);assert.equal(c.inferences,0);
 c.navigate(c.a);
 await assert.rejects(()=>c.scoped(c.a,()=>c.chat.send(c.a,'Summarize',[],c.submission([original.d.id]),{...c.authority(),projectId:randomUUID()})),/AUTHORITY/);
 assert.equal(c.reads.length,start);
 for(const forged of [
  {...c.submission([original.d.id]),sha256:original.d.sha256},
  {...c.submission([original.d.id]),messageId:randomUUID()},
  {...c.submission([original.d.id]),receipt:true},
  {...c.submission([original.d.id]),authorityEpoch:randomUUID()},
  {...c.submission([original.d.id]),id:'not-a-uuid'},
 ]){await assert.rejects(()=>c.send(forged as any),/INPUT|AUTHORITY/);assert.equal(c.reads.length,start);}
 const thread=await c.send(c.submission([original.d.id])),user=thread.messages.find(m=>m.role==='user')!;
 c.navigate(c.b);const reads=c.reads.length;
 for(const action of ['preview','bytes','reveal'] as const)await assert.rejects(()=>c.files.access(c.b,user.id,original.d.id,action,1,c.fileCheck(c.b)),/AUTHORIZED/);
 assert.equal(c.reads.length,reads);
});

test('F4 stored receipt metadata cannot substitute a file, message, submission, hash or epoch',async()=>{
 const c=await fixture(),original=await c.add(),s=c.submission([original.d.id]),thread=await c.send(s),user=thread.messages.find(m=>m.originalSubmission?.id===s.id)!;
 const mutations:Array<(m:any)=>void>=[
  m=>{m.attachmentReceipts![0]!.id=randomUUID();},m=>{m.attachmentReceipts![0]!.sha256='f'.repeat(64);},
  m=>{m.attachmentReceipts![0]!.bytes++;},m=>{m.attachmentReceipts![0]!.messageId=randomUUID();},
  m=>{const id=randomUUID();m.attachmentReceipts![0]!.submissionId=id;m.originalSubmission!.id=id;},
  m=>{const epoch=randomUUID();m.attachmentReceipts![0]!.authorityEpoch=epoch;m.originalSubmission!.authorityEpoch=epoch;},
  m=>{m.attachmentReceipts![0]!.owner=c.b;},m=>{m.attachmentReceipts![0]!.originalName='forged.txt';},
 ];
 for(const mutate of mutations){const forged=structuredClone(thread);mutate(forged.messages.find(m=>m.id===user.id)!);await c.service.chats.save(forged,true);const before=c.reads.length;await assert.rejects(()=>c.files.access(c.a,user.id,original.d.id,'bytes',1,c.fileCheck()),/AUTHORIZED|unreadable/);assert.equal(c.reads.length,before);}
 await c.service.chats.save(thread,true);
 assert.equal(sha((await c.files.access(c.a,user.id,original.d.id,'bytes',1,c.fileCheck())).bytes!),original.d.sha256);
});

for(const boundary of ['revoke','remove','stop'] as const)test(`F5 preaccept ${boundary} preserves originals and newer draft without dispatch`,async()=>{
 const c=await fixture(),original=await c.add(),s=c.submission([original.d.id]);await c.draft('Summarize');
 const extracted=deferred(),release=deferred(),dispatch=c.store.dispatchText.bind(c.store);
 c.store.dispatchText=async id=>{const text=await dispatch(id);extracted.resolve();await release.promise;return text;};
 const work=c.send(s);await extracted.promise;await c.draft('NEWER DRAFT');
 const newer=await c.add('NEWER ORIGINAL','newer.txt');
 if(boundary==='revoke')c.revoke();
 else if(boundary==='remove'){const reg=await c.load();c.persist(updateConversation(reg,c.a,{attachments:[newer.d.id]}));}
 else await c.scoped(c.a,()=>c.chat.stop(c.a));
 const reads=c.reads.length;release.resolve();await assert.rejects(()=>work,/STALE|REMOVED|abort/i);
 assert.equal(c.reads.length,reads);assert.equal(c.inferences,0);assert.equal(c.dispatches,0);
 assert.equal((await c.load()).drafts[c.a],'NEWER DRAFT');assert.ok((await c.pending()).includes(newer.d.id));
 if(boundary!=='remove')assert.ok((await c.pending()).includes(original.d.id));
 assert.equal(sha(c.bytes(original.d.id)),original.d.sha256);assert.equal((await c.service.chats.load(null,c.a)).messages.length,0);
});

test('F5 postaccept inference completion preserves newer draft text and added original',async()=>{
 const c=await fixture(),original=await c.add(),s=c.submission([original.d.id]);await c.draft('Summarize');
 const entered=deferred(),release=deferred();c.infer(async()=>{entered.resolve();await release.promise;});
 const work=c.send(s);await entered.promise;await c.draft('NEWER TEXT DURING INFERENCE');const newer=await c.add('NEWER BYTES','newer.txt');
 release.resolve();const result=await work;
 assert.equal(result.messages.at(-1)?.role,'assistant');assert.equal((await c.load()).drafts[c.a],'NEWER TEXT DURING INFERENCE');assert.deepEqual(await c.pending(),[newer.d.id]);
 assert.equal(sha(c.bytes(original.d.id)),original.d.sha256);assert.equal(sha(c.bytes(newer.d.id)),newer.d.sha256);
});

for(const boundary of ['navigate','delete','stop'] as const)test(`F6 accepted original survives late ${boundary}; no stale assistant or B mutation`,async()=>{
 const c=await fixture(),original=await c.add(),other=await c.add('B ORIGINAL','b.txt',c.b),s=c.submission([original.d.id]);
 await c.draft('B DRAFT',c.b);
 const entered=deferred(),release=deferred();c.infer(async()=>{entered.resolve();await release.promise;});
 const work=c.send(s);await entered.promise;
 const bBefore=JSON.stringify((await c.load()).conversations.find(v=>v.id===c.b));
 if(boundary==='navigate')c.navigate(c.b);
 else if(boundary==='delete'){const reg=await c.load();c.persist({...reg,conversations:reg.conversations.filter(v=>v.id!==c.a)});c.revoke();}
 else await c.scoped(c.a,()=>c.chat.stop(c.a));
 release.resolve();await assert.rejects(()=>work,/STALE|abort|OWNERSHIP/i);
 const saved=await c.service.chats.load(null,c.a);assert.equal(saved.messages.filter(m=>m.role==='user').length,1);assert.equal(saved.messages.some(m=>m.role==='assistant'),false);
 assert.equal(saved.messages[0]!.attachmentReceipts?.[0]?.sha256,original.d.sha256);
 assert.equal(JSON.stringify((await c.load()).conversations.find(v=>v.id===c.b)),bBefore);assert.equal((await c.load()).drafts[c.b],'B DRAFT');assert.equal(sha(c.bytes(other.d.id,c.b)),other.d.sha256);
 if(boundary==='delete'){assert.equal((await c.load()).conversations.some(v=>v.id===c.a),false);await assert.rejects(()=>c.files.access(c.a,saved.messages[0]!.id,original.d.id,'bytes',1,()=>{}),/AUTHORIZED/);}
});

test('F7 each acceptance persistence boundary restarts to pending or accepted with intact bytes and one identity',async(t)=>{
 const faults=['thread-1-before','thread-1-after','link-1-before','link-1-after','link-2-before','link-2-after','thread-2-before','thread-2-after','registry-before','registry-after','thread-3-before','thread-3-after'] as const;
 for(const fault of faults)await t.test(fault,async()=>{
  const c=await fixture(),one=await c.add(),two=await c.add('SECOND ORIGINAL\r\n','second.txt'),s=c.submission([one.d.id,two.d.id]);await c.draft('Summarize');
  let links=0,saves=0,fired=false;
  const fail=(at:string)=>{if(at===fault&&!fired){fired=true;throw Error('INJECTED_PERSISTENCE_'+fault);}};
  const link=c.store.linkMessage.bind(c.store);c.store.linkMessage=(id:string,owner:string,l:MessageFileLink)=>{const n=++links;fail(`link-${n}-before`);link(id,owner,l);fail(`link-${n}-after`);};
  const save=c.service.chats.save.bind(c.service.chats);c.service.chats.save=async(...args)=>{const n=++saves;fail(`thread-${n}-before`);await save(...args);fail(`thread-${n}-after`);};
  const registrySave=c.registry.saveRegistry;c.registry.saveRegistry=async reg=>{fail('registry-before');await registrySave(reg);fail('registry-after');};
  await assert.rejects(()=>c.send(s),/INJECTED_PERSISTENCE/);assert.equal(fired,true);assert.equal(c.inferences,0);
  const raw=await new LocalChats(c.chatRoot).load(null,c.a),wasAccepted=raw.messages.some(m=>m.originalSubmission?.id===s.id);
  const cold=await fixture(c.root),restored=await cold.open();assert.equal(cold.inferences,0);assert.ok(restored.messages.filter(m=>m.role==='user').length<=1);
  for(const file of [one,two])assert.equal(sha(cold.bytes(file.d.id)),file.d.sha256);
  if(!wasAccepted){assert.deepEqual(await cold.pending(),[one.d.id,two.d.id]);assert.equal((await cold.load()).drafts[c.a],'Summarize');for(const file of [one,two]){assert.equal(cold.store.held(file.d.id),false,'restart releases only unaccepted reservations');await assert.rejects(()=>cold.files.access(c.a,randomUUID(),file.d.id,'bytes',1,cold.fileCheck()),/AUTHORIZED/);}}
  assert.equal(restored.pendingOriginalReservation,undefined);
  const retried=await cold.send({...s,authorityEpoch:cold.epoch});
  assert.equal(retried.messages.filter(m=>m.role==='user').length,1);assert.equal(cold.inferences,wasAccepted?0:1);
  const after=cold.inferences,again=await cold.send({...s,authorityEpoch:cold.epoch});assert.equal(cold.inferences,after);assert.equal(again.messages.filter(m=>m.role==='user').length,1);
  const accepted=again.messages.find(m=>m.originalSubmission?.id===s.id)!;
  for(const file of [one,two])assert.equal(sha((await cold.files.access(c.a,accepted.id,file.d.id,'bytes',1,cold.fileCheck())).bytes!),file.d.sha256);
  json(join(c.root,'F7-recovery.json'),{fault,stateAfterFailure:wasAccepted?'accepted':'pending',userMessagesAfterRestart:restored.messages.filter(m=>m.role==='user').length,userMessagesAfterRetry:again.messages.filter(m=>m.role==='user').length,automaticInferenceOnRestart:0,explicitRetryInference:cold.inferences,originalDigests:[one,two].map(f=>({id:f.d.id,sha256:sha(cold.bytes(f.d.id))})),messageId:accepted.id,submissionId:s.id});
 });
});

test('F7 interrupted preaccept reservation recovery permits explicit pending removal without a leaked hold',async()=>{
 const c=await fixture(),original=await c.add(),s=c.submission([original.d.id]),save=c.service.chats.save.bind(c.service.chats);let writes=0;
 c.service.chats.save=async(...args)=>{if(++writes===2)throw Error('ACCEPTANCE_PUBLISH_FAILED');await save(...args);};
 await assert.rejects(()=>c.send(s),/ACCEPTANCE_PUBLISH_FAILED/);assert.equal(c.store.held(original.d.id),true);
 const cold=await fixture(c.root);assert.equal((await cold.open()).messages.length,0);assert.equal(cold.store.held(original.d.id),false);
 const reg=await cold.load();cold.persist(updateConversation(reg,c.a,{attachments:[]}));cold.store.remove(original.d.id);
 assert.throws(()=>cold.store.describe(original.d.id));assert.equal(sha(readFileSync(original.source)),original.d.sha256,'explicit store removal never removes the source file');
});

for(const transition of [1,2,3])test(`F7 authority revocation after temp flush ${transition} cannot publish stale local JSON`,async()=>{
 const c=await fixture(),original=await c.add(),s=c.submission([original.d.id]);await c.draft('Summarize');
 const req=createRequire(resolve('package.json')),fsp=req('node:fs/promises'),originalOpen=fsp.open;let synced=0;
 try{
  fsp.open=async function(path:any,...args:any[]){const handle=await originalOpen.call(this,path,...args);
   if(String(path).endsWith(c.a+'.json.tmp')){const originalSync=handle.sync.bind(handle);handle.sync=async()=>{await originalSync();if(++synced===transition)c.revoke();};}
   return handle;
  };
  await assert.rejects(()=>c.send(s),/STALE/);
 }finally{fsp.open=originalOpen;}
 assert.equal(synced,transition);assert.equal(c.inferences,0);
 const raw=await new LocalChats(c.chatRoot).load(null,c.a),accepted=raw.messages.some(m=>m.originalSubmission?.id===s.id);
 assert.equal(accepted,transition===3,'acceptance exists only when the earlier acceptance publish completed while authorized');
 const cold=await fixture(c.root),restored=await cold.open();assert.equal(cold.inferences,0);assert.equal(restored.messages.filter(m=>m.role==='user').length,accepted?1:0);assert.equal(sha(cold.bytes(original.d.id)),original.d.sha256);
 if(!accepted){assert.deepEqual(await cold.pending(),[original.d.id]);assert.equal(cold.store.held(original.d.id),false);assert.equal((await cold.load()).drafts[c.a],'Summarize');}
 json(join(c.root,'F7-flush-revocation.json'),{tempFlushTransition:transition,acceptedBeforeRevocation:accepted,acceptedMessagesAfterRestart:restored.messages.filter(m=>m.role==='user').length,automaticInferenceOnRestart:cold.inferences,originalSha256:sha(cold.bytes(original.d.id))});
});

test('F8 duplicate and conflict are idempotent; a later explicit submission is distinct',async()=>{
 const c=await fixture(),original=await c.add(),s=c.submission([original.d.id]),first=await c.send(s),message=first.messages.find(m=>m.originalSubmission?.id===s.id)!;
 const calls=c.inferences;
 assert.equal((await c.send(s)).messages.find(m=>m.originalSubmission?.id===s.id)?.id,message.id);assert.equal(c.inferences,calls);
 await assert.rejects(()=>c.send(s,'Different request'),/CONFLICT/);assert.equal(c.inferences,calls);
 const latest=await c.load();c.persist(updateConversation(latest,c.a,{attachments:[original.d.id]}));
 const later=c.submission([original.d.id]),second=await c.send(later),user=second.messages.find(m=>m.originalSubmission?.id===later.id)!;
 assert.notEqual(user.id,message.id);assert.notEqual(user.originalSubmission!.id,message.originalSubmission!.id);assert.equal(c.inferences,calls+1);
 const cold=await fixture(c.root);await cold.open();assert.equal(cold.inferences,0);await cold.send({...s,authorityEpoch:cold.epoch});assert.equal(cold.inferences,0);
});

test('F8 failed inference retains accepted original and does not turn duplicate into inference replay',async()=>{
 const c=await fixture(),original=await c.add(),s=c.submission([original.d.id]);c.infer(async()=>{throw Error('SYNTHETIC_INFERENCE_FAILURE');});
 const thread=await c.send(s);assert.equal(thread.messages.at(-1)?.role,'status');assert.match(thread.messages.at(-1)!.text,/SYNTHETIC_INFERENCE_FAILURE/);
 const user=thread.messages.find(m=>m.originalSubmission?.id===s.id)!;assert.equal(sha((await c.files.access(c.a,user.id,original.d.id,'bytes',1,c.fileCheck())).bytes!),original.d.sha256);
 const calls=c.inferences;await c.send(s);assert.equal(c.inferences,calls);assert.deepEqual(await c.pending(),[]);
});

test('F9 mixed text and image accepts only text; skipped image bytes remain pending',async()=>{
 const c=await fixture(),original=await c.add(),png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
 const image=c.store.stageBytes('image.png',png,c.a),reg=await c.load();assert.equal(image.status,'ready');c.persist(updateConversation(reg,c.a,{attachments:[original.d.id,image.id]}));
 const thread=await c.send(c.submission([original.d.id,image.id])),user=thread.messages.find(m=>m.role==='user')!;
 assert.deepEqual(user.attachmentReceipts?.map(r=>r.id),[original.d.id]);assert.deepEqual(user.originalSubmission?.attachmentIds,[original.d.id,image.id]);assert.deepEqual(await c.pending(),[image.id]);assert.equal(sha(c.bytes(image.id)),sha(png));
 const calls=c.inferences;await assert.rejects(()=>c.send(c.submission([image.id]),''),/reads text attachments only/);assert.equal(c.inferences,calls);assert.deepEqual(await c.pending(),[image.id]);
});

for(const kind of ['missing','blocked','oversize','unsupported'] as const)test(`F9 ${kind} input refuses acceptance and preserves draft/pending metadata`,async()=>{
 const c=await fixture(),file=await c.add(kind==='oversize'?'x'.repeat(8100):'SYNTHETIC ORIGINAL\n',kind==='blocked'?'.env':kind==='unsupported'?'archive.zip':'original.txt');await c.draft('Keep draft');
 if(kind==='missing')unlinkSync(c.payloadPath(file.d.id));
 const s=c.submission([file.d.id]);await assert.rejects(()=>c.send(s,'Keep draft'));
 assert.equal(c.inferences,0);assert.equal((await c.service.chats.load(null,c.a)).messages.length,0);assert.deepEqual(await c.pending(),[file.d.id]);assert.equal((await c.load()).drafts[c.a],'Keep draft');
 if(kind!=='missing')assert.equal(sha(c.bytes(file.d.id)),file.d.sha256);
});

for(const kind of ['missing','changed'] as const)test(`F9 accepted ${kind} original is unavailable and cannot export reconstructed text`,async()=>{
 const c=await fixture(),original=await c.add(),thread=await c.send(c.submission([original.d.id])),user=thread.messages.find(m=>m.role==='user')!;
 if(kind==='missing')unlinkSync(c.payloadPath(original.d.id));else writeFileSync(c.payloadPath(original.d.id),'Z'.repeat(Buffer.byteLength(original.body)));
 const cold=await fixture(c.root),restored=await cold.open();assert.equal(restored.messages.find(m=>m.id===user.id)?.attachmentReceipts?.[0]?.sha256,original.d.sha256);
 assert.notEqual((await cold.files.access(c.a,user.id,original.d.id,'stat',1,cold.fileCheck())).state,'available');
 await assert.rejects(()=>cold.files.access(c.a,user.id,original.d.id,'bytes',1,cold.fileCheck()));assert.equal(cold.inferences,0);
});

test('F10 legacy threads load without receipts and malformed optional receipts never authorize bytes',async()=>{
 const c=await fixture(),original=await c.add(),old:LocalThread={id:c.a,projectId:null,messages:[{id:randomUUID(),role:'user',text:'Legacy local request',at:new Date().toISOString()}]};
 await c.service.chats.save(old,true);assert.deepEqual((await c.open()).messages,old.messages);assert.equal(c.inferences,0);
 const invalid:any=structuredClone(old);invalid.messages[0].attachmentReceipts=[{id:original.d.id,name:'forged.txt',bytes:1,sha256:'f'.repeat(64)}];invalid.messages[0].originalSubmission={id:'bad'};
 await c.service.chats.save(invalid,true);const loaded=await c.open();assert.equal(loaded.messages[0]!.attachmentReceipts,undefined);assert.equal(loaded.messages[0]!.text,'Legacy local request');
 const before=c.reads.length;await assert.rejects(()=>c.files.access(c.a,old.messages[0]!.id,original.d.id,'bytes',1,c.fileCheck()),/AUTHORIZED/);assert.equal(c.reads.length,before);
});

test('F1/F2/F3 DOCX extraction is input only; restart exports the exact original ZIP bytes',async()=>{
 const c=await fixture(),docx=fixtureDocx;
 const bytes=docx('SYNTHETIC DOCUMENT BODY'),source=join(c.root,'source.docx');writeFileSync(source,bytes);
 const d=await c.store.validateForAdmission(c.store.stageFile(source,c.a));
 c.persist(updateConversation(await c.load(),c.a,{attachments:[d.id]}));
 const thread=await c.send(c.submission([d.id])),user=thread.messages.find(m=>m.role==='user')!,receipt=user.attachmentReceipts![0];
 assert.ok(c.inputs.some(v=>v.includes('SYNTHETIC DOCUMENT BODY')));assert.equal(receipt.sha256,sha(bytes));assert.equal(receipt.bytes,bytes.length);
 const cold=await fixture(c.root);await cold.open();const exported=await cold.files.access(c.a,user.id,d.id,'bytes',1,cold.fileCheck());
 const target=join(c.root,'exported.docx');writeFileSync(target,exported.bytes!);assert.deepEqual(readFileSync(target),readFileSync(source));
 assert.equal(readFileSync(target).subarray(0,2).toString(),'PK');assert.equal(cold.inferences,0);
 json(join(c.root,'F1-F3-docx-digests.json'),{source,export:target,sourceSha256:sha(bytes),receiptSha256:receipt.sha256,exportSha256:sha(readFileSync(target)),bytes:bytes.length,extraction:'text-only; original DOCX ZIP bytes retained'});
});

test('F8/F10 message retention cannot turn an old accepted submission into a fresh inference',async()=>{
 const c=await fixture(),original=await c.add(),s=c.submission([original.d.id]),thread=await c.send(s);
 for(let i=0;i<200;i++)thread.messages.push({id:randomUUID(),role:'status',text:'Synthetic retained status '+i,at:new Date().toISOString()});
 await c.service.chats.save(thread,true);const cold=await fixture(c.root),loaded=await cold.open();
 assert.equal(loaded.messages.length,200);assert.equal(loaded.messages.some(m=>m.originalSubmission?.id===s.id),false);
 await assert.rejects(()=>cold.send({...s,authorityEpoch:cold.epoch}),/RETIRED_OR_UNAVAILABLE/);
 assert.equal(cold.inferences,0);assert.equal(sha(cold.bytes(original.d.id)),original.d.sha256);
});

// Continuation A: production LocalChats validation, MAIN admission and disk
// restart. The legacy fallback lets these same success oracles reproduce the
// original 4096 failure before the cursor implementation is applied.
function cursorSubmission(c:Awaited<ReturnType<typeof fixture>>,thread:LocalThread):LocalOriginalSubmission {
 const cursor=(thread as any).submissionCursor;
 return cursor?{id:cursor.nextId,generation:cursor.generation,sequence:cursor.nextSequence,attachmentIds:[],authorityEpoch:c.epoch} as LocalOriginalSubmission:c.submission([]);
}
function openCursor(c:Awaited<ReturnType<typeof fixture>>):Promise<LocalThread>{return c.scoped(c.a,()=>c.chat.open(c.a,true));}
function seededHistory(count:number):NonNullable<LocalThread['submissionHistory']>{
 return Array.from({length:count},(_,i)=>({id:randomUUID(),messageId:randomUUID(),requestSha256:sha('accepted legacy fixture '+i)}));
}
for(const count of [4095,4096])test(`C1/C2 text-only explicit sends cross ${count} accepted legacy identities and restart without replay`,async()=>{
 const c=await fixture(),history=seededHistory(count);
 await c.service.chats.save({id:c.a,projectId:null,messages:[],submissionHistory:history},true);
 const valid=await new LocalChats(c.chatRoot).load(null,c.a);assert.equal(valid.submissionHistory?.length,count);
 const opened=await openCursor(c),s=cursorSubmission(c,opened),first=await c.send(s,'Boundary explicit text');
 const accepted=first.messages.find(m=>m.originalSubmission?.id===s.id)!;
 assert.ok(accepted,'real MAIN accepted user message');assert.equal(c.inferences,1);assert.equal(c.reads.length,0);
 const cold=await fixture(c.root),reopened=await openCursor(cold);assert.equal(cold.inferences,0);
 const repeated=await cold.send({...s,authorityEpoch:cold.epoch},'Boundary explicit text');
 assert.equal(repeated.messages.filter(m=>m.originalSubmission?.id===s.id).length,1);assert.equal(cold.inferences,0);
 await assert.rejects(()=>cold.send({...s,authorityEpoch:cold.epoch},'Conflicting retry'),/CONFLICT/);assert.equal(cold.inferences,0);
 const next=cursorSubmission(cold,reopened),second=await cold.send(next,'Later explicit text');
 assert.notEqual(next.id,s.id);assert.equal(cold.inferences,1);
 const durable=await new LocalChats(c.chatRoot).load(null,c.a),cursor=(durable as any).submissionCursor;
 assert.equal(durable.submissionHistory?.length,count,'new fenced submissions do not grow the legacy index');
 assert.equal(cursor.nextSequence,3);assert.ok(durable.messages.length<=200);
 assert.equal(second.messages.filter(m=>m.role==='user').length,2);
 json(join(c.root,`C1-C2-boundary-${count}.json`),{seededLegacyAccepted:count,totalAccepted:count+2,legacyIndexEntries:durable.submissionHistory?.length,cursor,firstMessageId:accepted.id,secondSubmissionId:next.id,originalInferenceCalls:c.inferences,coldInferenceCalls:cold.inferences,retryInferenceCalls:0,protectedPayloadReads:c.reads.length+cold.reads.length,durableThreadSha256:sha(readFileSync(join(c.chatRoot,'conversations','threads',c.a+'.json')))});
});

test('C1 malformed 4097-entry legacy index is rejected by actual LocalChats instead of being silently compacted',async()=>{
 const c=await fixture();await c.service.chats.save({id:c.a,projectId:null,messages:[],submissionHistory:seededHistory(4097)},true);
 const path=join(c.chatRoot,'conversations','threads',c.a+'.json'),before=sha(readFileSync(path));
 await assert.rejects(()=>new LocalChats(c.chatRoot).load(null,c.a),/unreadable/);
 await assert.rejects(()=>c.send(c.submission([]),'New text'),/unreadable/);
 assert.equal(sha(readFileSync(path)),before);assert.equal(c.inferences,0);assert.equal(c.reads.length,0);
 json(join(c.root,'C1-invalid-legacy-index.json'),{legacyEntries:4097,load:'rejected',send:'rejected',durableSha256:before,unchanged:true,inferences:0});
});

test('C2 retained legacy identity and aged legacy/fenced identities never repeat inference after restart',async()=>{
 const c=await fixture(),legacy=c.submission([]),initial=await c.send(legacy,'Accepted before cursor migration');
 initial.submissionHistory=[...initial.submissionHistory!,...seededHistory(4095)];
 await c.service.chats.save(initial,true);assert.equal((await c.service.chats.load(null,c.a)).submissionHistory?.length,4096);
 const opened=await openCursor(c);await c.send(legacy,'Accepted before cursor migration');assert.equal(c.inferences,1);
 const fenced=cursorSubmission(c,opened),accepted=await c.send(fenced,'Accepted fenced text');assert.equal(c.inferences,2);
 accepted.messages.push(...Array.from({length:201},(_,i)=>({id:randomUUID(),role:'status' as const,text:'Synthetic retained status '+i,at:new Date().toISOString()})));
 await c.service.chats.save(accepted,true);
 const cold=await fixture(c.root),retained=await openCursor(cold);assert.equal(retained.messages.length,200);
 assert.equal(retained.messages.some(m=>m.originalSubmission?.id===legacy.id||m.originalSubmission?.id===fenced.id),false);
 for(const [s,text] of [[legacy,'Accepted before cursor migration'],[fenced,'Accepted fenced text']] as const){
  await assert.rejects(()=>cold.send({...s,authorityEpoch:cold.epoch},text),/RETIRED|UNAVAILABLE/);
  assert.equal(cold.inferences,0);
 }
 const fresh=cursorSubmission(cold,retained);await cold.send(fresh,'New text after retention');assert.equal(cold.inferences,1);
 const durable=await new LocalChats(c.chatRoot).load(null,c.a);
 assert.equal(durable.submissionHistory?.length,4096);assert.equal((durable as any).submissionCursor.nextSequence,3);assert.equal(durable.messages.length,200);
 json(join(c.root,'C2-retention-replay.json'),{retainedMessages:durable.messages.length,legacyIndexEntries:durable.submissionHistory?.length,retiredLegacyId:legacy.id,retiredFencedId:fenced.id,retiredReplayInferenceCalls:0,newExplicitInferenceCalls:cold.inferences,cursor:(durable as any).submissionCursor});
});

test('C2 finite cursor rollover admits a new generation while permanently refusing the retired generation',async()=>{
 const c=await fixture(),thread=await openCursor(c),cursor=(thread as any).submissionCursor;
 assert.ok(cursor,'MAIN must issue a durable submission cursor');
 cursor.nextSequence=Number.MAX_SAFE_INTEGER;await c.service.chats.save(thread,true);
 const valid=await new LocalChats(c.chatRoot).load(null,c.a),last=cursorSubmission(c,valid);
 const accepted=await c.send(last,'Final sequence of generation'),nextCursor=(accepted as any).submissionCursor;
 assert.notEqual(nextCursor.generation,cursor.generation);assert.equal(nextCursor.nextSequence,1);assert.equal(c.inferences,1);
 const cold=await fixture(c.root),reopened=await openCursor(cold);
 await assert.rejects(()=>cold.send({...last,authorityEpoch:cold.epoch},'Final sequence of generation'),/RETIRED|UNAVAILABLE|CURSOR|GENERATION/);
 assert.equal(cold.inferences,0);
 await cold.send(cursorSubmission(cold,reopened),'First sequence of next generation');assert.equal(cold.inferences,1);
 json(join(c.root,'C2-generation-rollover.json'),{retiredGeneration:cursor.generation,currentGeneration:nextCursor.generation,currentSequence:nextCursor.nextSequence,retiredReplayInferenceCalls:0,newGenerationInferenceCalls:1});
});

test('C2 malformed durable replay cursor fails closed without file replacement or inference',async()=>{
 const c=await fixture(),thread=await openCursor(c),cursor=(thread as any).submissionCursor;assert.ok(cursor);
 const path=join(c.chatRoot,'conversations','threads',c.a+'.json');
 for(const mutation of [{nextSequence:0},{nextSequence:1.5},{nextSequence:Number.MAX_SAFE_INTEGER+1},{nextId:'invalid'},{generation:'invalid'}]){
  const invalid={...thread,submissionCursor:{...cursor,...mutation}} as LocalThread;
  await c.service.chats.save(invalid,true);const before=sha(readFileSync(path));
  await assert.rejects(()=>new LocalChats(c.chatRoot).load(null,c.a),/unreadable/);
  await assert.rejects(()=>c.send(cursorSubmission(c,thread),'No replay'),/unreadable/);
  assert.equal(sha(readFileSync(path)),before);assert.equal(c.inferences,0);
 }
});

test('C2 stripped, substituted and future cursor identities cannot replay an accepted ID as a fresh legacy send',async()=>{
 const c=await fixture(),opened=await openCursor(c),s=cursorSubmission(c,opened);
 const first=await c.send(s,'Accepted once');assert.equal(c.inferences,1);
 const cursor=(first as any).submissionCursor;assert.ok(cursor);
 const stripped={id:s.id,attachmentIds:[],authorityEpoch:c.epoch};
 const forged=[stripped,{...stripped,generation:cursor.generation,sequence:cursor.nextSequence},
  {...s,id:cursor.nextId,sequence:cursor.nextSequence+1},
  {...s,generation:randomUUID(),sequence:cursor.nextSequence,id:cursor.nextId}];
 for(const replay of forged){await assert.rejects(()=>c.send(replay as LocalOriginalSubmission,'Accepted once'),/CURSOR|RETIRED|UNAVAILABLE|SUBMISSION/);assert.equal(c.inferences,1);}
 const cold=await fixture(c.root);await openCursor(cold);
 await assert.rejects(()=>cold.send({...stripped,authorityEpoch:cold.epoch},'Accepted once'),/CURSOR|SUBMISSION/);assert.equal(cold.inferences,0);
 json(join(c.root,'C2-stripped-replay.json'),{acceptedId:s.id,forgedRequests:forged.length,coldStrippedReplay:'rejected',replayInferenceCalls:0,payloadReads:c.reads.length+cold.reads.length});
});

for(const fault of ['before','after'] as const)test(`C2 cursor and acceptance share one durable commit when acceptance save fails ${fault} publication`,async()=>{
 const c=await fixture(),opened=await openCursor(c),s=cursorSubmission(c,opened),save=c.service.chats.save.bind(c.service.chats);let writes=0;
 c.service.chats.save=async(...args)=>{writes++;if(writes===2&&fault==='before')throw Error('C2_SYNTHETIC_PUBLICATION_FAILURE');await save(...args);if(writes===2&&fault==='after')throw Error('C2_SYNTHETIC_PUBLICATION_FAILURE');};
 await assert.rejects(()=>c.send(s,'Durable retry boundary'),/C2_SYNTHETIC_PUBLICATION_FAILURE/);assert.equal(c.inferences,0);
 const cold=await fixture(c.root),reopened=await openCursor(cold),accepted=fault==='after';
 assert.equal(reopened.messages.filter(m=>m.originalSubmission?.id===s.id).length,accepted?1:0);
 assert.equal((reopened as any).submissionCursor.nextSequence,accepted?2:1);assert.equal(cold.inferences,0);
 const retried=await cold.send({...s,authorityEpoch:cold.epoch},'Durable retry boundary');
 assert.equal(retried.messages.filter(m=>m.originalSubmission?.id===s.id).length,1);assert.equal(cold.inferences,accepted?0:1);
 const durable=await new LocalChats(c.chatRoot).load(null,c.a);assert.equal((durable as any).submissionCursor.nextSequence,2);
 json(join(c.root,`C2-cursor-commit-${fault}.json`),{fault,acceptedAtRestart:accepted,cursorSequenceAtRestart:(reopened as any).submissionCursor.nextSequence,retryInferenceCalls:cold.inferences,acceptedMessagesAfterRetry:1,durableNextSequence:(durable as any).submissionCursor.nextSequence});
});

test('C2 accepted sequence cannot be downgraded by deleting or rewinding its durable cursor',async()=>{
 const c=await fixture(),opened=await openCursor(c),s=cursorSubmission(c,opened),text='Accepted cursor cannot disappear';
 const accepted=await c.send(s,text);assert.equal(c.inferences,1);
 const valid=await new LocalChats(c.chatRoot).load(null,c.a),path=join(c.chatRoot,'conversations','threads',c.a+'.json');
 const acceptedMessageId=accepted.messages.find(m=>m.originalSubmission?.id===s.id)!.id,attempts:Array<{mutation:string;durableSha256:string;inferences:number}>=[];
 for(const mutation of ['deleted','rewound'] as const){
  const invalid=structuredClone(valid);
  if(mutation==='deleted')delete invalid.submissionCursor;
  else invalid.submissionCursor!.nextSequence=s.sequence!;
  await c.service.chats.save(invalid,true);const before=sha(readFileSync(path)),cold=await fixture(c.root);
  await assert.rejects(()=>new LocalChats(c.chatRoot).load(null,c.a),/unreadable/);
  await assert.rejects(()=>cold.send({...s,authorityEpoch:cold.epoch},text),/unreadable/);
  await assert.rejects(()=>cold.send({id:s.id,attachmentIds:[],authorityEpoch:cold.epoch},text),/unreadable/);
  assert.equal(cold.inferences,0);assert.equal(sha(readFileSync(path)),before);
  attempts.push({mutation,durableSha256:before,inferences:cold.inferences});
 }
 await c.service.chats.save(valid,true);const restored=await fixture(c.root);await openCursor(restored);
 const retry=await restored.send({...s,authorityEpoch:restored.epoch},text);
 assert.equal(restored.inferences,0);assert.equal(retry.messages.filter(m=>m.originalSubmission?.id===s.id).length,1);
 assert.equal(retry.messages.find(m=>m.originalSubmission?.id===s.id)?.id,acceptedMessageId);
 json(join(c.root,'C2-accepted-cursor-inconsistency.json'),{acceptedId:s.id,acceptedMessageId,attempts,restoredReplayInferenceCalls:restored.inferences,restoredMessageId:acceptedMessageId});
});
