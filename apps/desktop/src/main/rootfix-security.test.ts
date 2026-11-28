import {RunIdentityStore} from '../../../../packages/run-identity/src/index.mjs';
import {OPERATION_REGISTRY,requireOperation} from './operation-registry.js';
import {readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {finalConversationDispatch,withConversationOperation} from './conversation-operation.js';
import {RetainedDisclosure} from './retained-disclosure.js';
import {LocalRuntime} from './muxboost/runtime.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {blankRegistry,addProject,addConversation,updateConversation,deleteConversation} from '@muse-code-desktop/domain/projects';
import {TrustedConversationAuthority,type NativeAuthoritySurface} from './trusted-conversation-authority.js';
import {conversationAuthorityIpc} from './trusted-conversation-ipc.js';
import {AttachmentStore} from './attachments.js';
import {AttachmentScopes} from './attachment-ownership.js';
import {registerScopedAttachmentIpc} from './scoped-attachment-ipc.js';
import {secureIpc} from './providers/secure-ipc.js';
import {TrustedCrossFiles,sameCrossDestination} from './trusted-cross-files.js';
import {ProviderCoordinator,type ProviderAdapter} from './providers/core.js';
import {ProviderConversations,registerProviderConversationIpc} from './providers/conversations.js';
import {conversationFile} from './conversation-files.js';
import {registerInspect,INSPECT_CONSENT} from './muxboost/inspect.js';

async function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'authority-synthetic-')),store=new AttachmentStore();store.init(join(dir,'attachments'));
 let reg=addProject(blankRegistry(),dir,'Synthetic P').registry;reg=addProject(reg,dir+'/q','Synthetic Q').registry;
 for(const [title,p]of[['A',reg.projects[0].id],['B',reg.projects[1].id]])reg=addConversation(reg,p,title).registry;
 const a=reg.conversations.find(c=>c.title==='A')!,b=reg.conversations.find(c=>c.title==='B')!;
 const one=store.stageText(b.id,'B_CANARY_ALDER_27','one.txt'),two=store.stageText(b.id,'B_CANARY_RIVER_83','two.txt');
 reg=updateConversation(reg,b.id,{messages:[{id:'bmsg',role:'assistant',text:'B_SECRET_TRANSCRIPT',state:'completed',at:new Date().toISOString()}],attachments:[one.id,two.id]});
 reg={...reg,drafts:{[b.id]:'B_SECRET_DRAFT'}};
 let chosen:string|null=null,many:string[]|null=null,allow=false,clock=1000,confirmations=0;
 let chooserPause:Promise<void>|undefined;
 const sender:any={id:1,isDestroyed:()=>false,once:()=>{},on:()=>{}},frame={},event={sender,senderFrame:frame};sender.mainFrame=frame;
 const native:NativeAuthoritySurface={choose:async options=>{assert.ok(chosen===null||options.some(o=>o.key===chosen));return chosen;},chooseMany:async()=>{await chooserPause;return many;},confirm:async()=>{confirmations++;return allow;},flush:async()=>{},resume:()=>{}};
 const load=async()=>reg,save=async(next:typeof reg)=>{reg=next;},valid=(e:any)=>e.sender===sender&&e.senderFrame===sender.mainFrame;
 const authority=new TrustedConversationAuthority(load,native,valid,()=>clock,new RunIdentityStore(join(dir,'run-identities')));
 const handlers=new Map<string,any>(),raw:any={handle:(c:string,f:any)=>{assert.ok(!handlers.has(c),'duplicate '+c);handlers.set(c,f);}};
 let binding:any={providerId:'codex',connectionId:'dummy-connection',accountId:'dummy-account',runtimeId:'dummy-runtime',generation:1,sessionId:'dummy-session',runtimeSessionId:'dummy-native',modelId:'dummy-model',projectPath:dir};
 const cross=new TrustedCrossFiles(authority,load,()=>store,(owner,session)=>{assert.equal(owner,a.id);assert.equal(session,binding.sessionId);return binding;},()=>clock);
 const ipc=conversationAuthorityIpc(secureIpc(raw,valid),authority,{load,save,crossFiles:cross});
 const scopes=new AttachmentScopes(load,valid,undefined,(e,kind,id,project)=>{return kind==='conversation'?authority.assert(e,id):authority.draftAttachment(e,project);});
 registerScopedAttachmentIpc(ipc,()=>store,scopes,{} as any,save,dir);
 ipc.handle('project:listRecent',async()=>reg);
 ipc.handle('conv:update',async(_e,id,patch)=>{reg=updateConversation(reg,id,patch);return reg.conversations.find(c=>c.id===id);});
 ipc.handle('conv:remove',async(_e,id)=>{reg=deleteConversation(reg,id).registry;});
 ipc.handle('conv:bulkArchive',async(_e,ids,archived)=>{for(const id of ids)reg=updateConversation(reg,id,{archived});});
 ipc.handle('project:remove',async(_e,id)=>{reg={...reg,projects:reg.projects.filter(p=>p.id!==id),conversations:reg.conversations.filter(c=>c.projectId!==id)};});
 ipc.handle('conv:add',async(_e,id)=>{const next=addConversation(reg,id,'New');reg=next.registry;return next.conversation;});
 ipc.handle('conv:reasoning',async(_e,id)=>{reg={...reg,conversations:reg.conversations.map(c=>c.id===id?{...c,title:'changed'}:c)};});
 ipc.handle('provider:conversationOpen',async()=>binding);
 let sinkDestination:any;let sends=0;ipc.handle('provider:send',async(_e,_cid,_sid,_rid,prompt,_ids,_skills,dispatch)=>{await finalConversationDispatch(sinkDestination??binding);sends++;return prompt+(dispatch?.text??'');});
 ipc.handle('provider:stop',async()=>true);ipc.handle('provider:decide',async()=>true);
 for(const name of ['muxboost:thread','muxboost:chat','muxboost:assist','muxboost:preview','muxboost:remember','muxboost:githubReviewPrepare','muxboost:githubReviewRun'])ipc.handle(name,async()=>{throw Error('PRIVILEGED_LISTENER_REACHED');});
 const call=(channel:string,...args:any[])=>handlers.get(channel)(event,...args);
 async function select(id:string){chosen='chat:'+id;await call('authority:pick');chosen=null;}
 await select(a.id);let generation=0;
 const view=async(id=a.id)=>call('attach:view','conversation',id,null,++generation);
 return{native,dir,store,one,two,a,b,authority,cross,ipc,handlers,event,sender,frame,load,save,call,view,select,
  choose:(key:string|null)=>chosen=key,batch:(ids:string[]|null)=>many=ids,allow:(v:boolean)=>allow=v,
  time:(n:number)=>clock=n,binding:()=>binding,setBinding:(patch:any)=>binding={...binding,...patch},
  sinkDestination:(v:any)=>sinkDestination=v,pauseChooser:(p:Promise<void>)=>chooserPause=p,confirmations:()=>confirmations,sends:()=>sends,done:()=>{authority.close();rmSync(dir,{recursive:true,force:true});}};
}

test('ROOT-REG: unknown privileged registration is rejected; phantom apply is absent',async()=>{
 const f=await fixture();try{assert.throws(()=>f.ipc.handle('muxboost:unreviewedPrivileged' as any,()=>{}),/IPC_POLICY_UNREGISTERED/);assert.ok(!f.handlers.has('muxboost:apply'));}finally{f.done();}
});
test('ROOT-BULK: approved multi-target archive works; Cancel and changed targets have zero effects',async()=>{
 const f=await fixture();try{
  const original=JSON.stringify(await f.load());await assert.rejects(()=>f.call('conv:bulkArchive',[f.a.id,f.b.id],true),/CANCELLED/);assert.equal(JSON.stringify(await f.load()),original);
  f.allow(true);await f.call('conv:bulkArchive',[f.a.id,f.b.id],true);assert.ok((await f.load()).conversations.every(c=>c.archived));
  await f.call('conv:bulkArchive',[f.a.id,f.b.id],false);assert.ok((await f.load()).conversations.every(c=>!c.archived));
  const confirm=f.native.confirm;f.native.confirm=async()=>{await f.save(updateConversation(await f.load(),f.b.id,{title:'changed during decision'}));return true;};
  await assert.rejects(()=>f.call('conv:bulkArchive',[f.a.id,f.b.id],true),/BULK_TARGET_CHANGED/);assert.ok((await f.load()).conversations.every(c=>!c.archived));f.native.confirm=confirm;
 }finally{f.done();}
});
test('ROOT-SHARE: one admitted share, concurrent reuse denied without revoking first; retained context requires fresh consent',async()=>{
 const f=await fixture();try{
  await f.call('provider:conversationOpen',f.a.id);f.allow(true);f.batch([f.one.id]);await f.cross.select(f.event,'dummy-session');
  const first=await f.cross.prepare(f.event,f.a.id,'dummy-session',randomUUID());assert.ok(first);
  await assert.rejects(()=>f.cross.prepare(f.event,f.a.id,'dummy-session',randomUUID()),/TASK_MISMATCH/);
  await first.beforeDispatch();await assert.rejects(first.beforeDispatch,/SHARE_REPLAY/);first.finish('completed');
  assert.equal((await f.cross.retained.get(f.a.id)).length,0,'admission helper alone is not a transport attempt');
  await f.cross.retained.mark(f.a.id,['a'.repeat(64)]); // Explicit synthetic legacy quarantine for retained-consent checks.
  f.allow(false);await assert.rejects(()=>f.call('provider:send',f.a.id,'dummy-session',randomUUID(),'no silent retained reuse',[],[]),/RETAINED_CONTEXT_SHARE_CANCELLED/);assert.equal(f.sends(),0);
  f.allow(true);await f.call('provider:send',f.a.id,'dummy-session',randomUUID(),'explicit retained reuse',[],[]);assert.equal(f.sends(),1);
 }finally{f.done();}
});
test('ROOT-RETAIN: content-free retained-context ledger survives reopening and fails closed on malformed storage',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'retained-fixture-'));try{
  const one=new RetainedDisclosure(dir);await one.mark('owner-a',['a'.repeat(64)]);
  assert.deepEqual(await new RetainedDisclosure(dir).get('owner-a'),['a'.repeat(64)]);assert.deepEqual(await one.get('owner-b'),[]);
  const bytes=readFileSync(join(dir,'authority-retained-disclosure.json'),'utf8');assert.ok(!bytes.includes('owner-a'));
  writeFileSync(join(dir,'authority-retained-disclosure.json'),'{}');await assert.rejects(()=>new RetainedDisclosure(dir).get('owner-a'),/LEDGER_INVALID/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('ROOT-RUNTIME: actual LocalRuntime.complete denies at final fetch, then accepts a fresh authorized call',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'runtime-boundary-'));const original=globalThis.fetch;
 const states:any={high:{metrics:{},runtime:'Stopped'},eco:{metrics:{},runtime:'Stopped'}};
 const runtime=new LocalRuntime(dir,{} as any,{states} as any);runtime.load=async()=>{};
 let requests=0,allowed=false;
 globalThis.fetch=async()=>{requests++;return new Response(JSON.stringify({choices:[{message:{content:'ACTUAL_LOCAL_TRANSPORT_FIXTURE'},finish_reason:'stop'}]}),{status:200});};
 const operation={owner:'a',project:null,route:'muxboost:chat',check:()=>{},confirm:async()=>false,dispatch:async()=>{if(!allowed)throw Error('TEST_REVOKED_AT_FINAL_SEND');}};
 try{
  await assert.rejects(()=>withConversationOperation(operation,()=>runtime.complete('high',false,[{role:'user',content:'synthetic'}])),/REVOKED_AT_FINAL_SEND/);assert.equal(requests,0);
  allowed=true;const result=await withConversationOperation(operation,()=>runtime.complete('high',false,[{role:'user',content:'synthetic'}]));assert.equal(requests,1);assert.equal(result.choices[0].message.content,'ACTUAL_LOCAL_TRANSPORT_FIXTURE');
 }finally{globalThis.fetch=original;await runtime.unload();rmSync(dir,{recursive:true,force:true});}
});

test('ROOT-RECIPIENT: each account, connection, session, provider or model change is a distinct destination',()=>{
 const a={providerId:'codex',connectionId:'connection-a',accountId:'account-a',sessionId:'session-a',modelId:'model-a'};
 assert.ok(sameCrossDestination(a,{...a}));for(const key of Object.keys(a)){assert.equal(sameCrossDestination(a,{...a,[key]:'changed'}),false,key);const b={...a} as any;delete b[key];assert.equal(sameCrossDestination(a,b),false,'missing '+key);}
});

test('ROOT-REGISTRATION: every actual literal MAIN handle registration has an explicit policy entry',()=>{
 const base=resolve(process.cwd(),'apps/desktop/src/main');let checked=0;const missing:string[]=[];
 const walk=(dir:string)=>{for(const name of readdirSync(dir,{withFileTypes:true})){const p=join(dir,name.name);if(name.isDirectory())walk(p);else if(name.name.endsWith('.ts')&&!name.name.includes('.test.')){const source=readFileSync(p,'utf8');for(const m of source.matchAll(/\.handle\(\s*['"]([^'"]+)['"]\s*[,)]/g)){if(m[1]==='muxcode-pdf')continue;checked++;if(!Object.hasOwn(OPERATION_REGISTRY,m[1]))missing.push(m[1]+' in '+p);else assert.doesNotThrow(()=>requireOperation(m[1]));}}}};
 walk(base);assert.ok(checked>200,'actual source registrations were inspected');assert.deepEqual(missing,[]);
 for(const c of['attach:previewText','attach:previewImage','attach:previewMedia','attach:previewPdf'])assert.doesNotThrow(()=>requireOperation(c));
});

test('ROOT-RECIPIENT-EFFECT: changed actual account/connection is denied before transport after original share consent',async()=>{
 for(const key of['accountId','connectionId']){const f=await fixture();try{
  await f.call('provider:conversationOpen',f.a.id);f.allow(true);f.batch([f.one.id]);await f.cross.select(f.event,'dummy-session');
  f.sinkDestination({...f.binding(),[key]:'different-recipient'});const prompts:string[]=[];
  f.native.confirm=async message=>{prompts.push(message);return !message.includes('additional recipient');};
  await assert.rejects(()=>f.call('provider:send',f.a.id,'dummy-session',randomUUID(),'synthetic share',[],[]),/CROSS_FILE_RECIPIENT_CANCELLED/);
  assert.equal(f.sends(),0);assert.equal(prompts.length,2);assert.equal(f.cross.has(),false);
 }finally{f.done();}}
});

test('ROOT-CANCEL: a service fallback cannot prompt or dispatch again after disclosure denial',async()=>{
 const f=await fixture();try{
  await f.cross.retained.mark(f.a.id,['a'.repeat(64)]);let sent=0;
  f.ipc.handle('muxboost:inspectRun',async()=>{
   const errors:string[]=[];
   for(let n=0;n<2;n++)try{await finalConversationDispatch(f.binding());sent++;}catch(error){errors.push(String(error));}
   return errors;
  });
  const before=f.confirmations();const denied=await f.call('muxboost:inspectRun',{});
  assert.equal(denied.length,2);assert.ok(denied.every((s:string)=>s.includes('RETAINED_CONTEXT_SHARE_CANCELLED')));
  assert.equal(f.confirmations()-before,1);assert.equal(sent,0);
  f.allow(true);const allowed=await f.call('muxboost:inspectRun',{});
  assert.deepEqual(allowed,[]);assert.equal(f.confirmations()-before,2);assert.equal(sent,2);
 }finally{f.done();}
});
