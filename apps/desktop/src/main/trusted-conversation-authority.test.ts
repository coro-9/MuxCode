import {RunIdentityStore} from '../../../../packages/run-identity/src/index.mjs';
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
import {TrustedCrossFiles} from './trusted-cross-files.js';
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
 const authority=new TrustedConversationAuthority(load,native,valid,()=>clock,new RunIdentityStore(join(dir,'run-identity')));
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
 let sends=0;ipc.handle('provider:send',async(_e,_cid,_sid,_rid,prompt,_ids,_skills,dispatch)=>{if(dispatch)await dispatch.beforeDispatch();sends++;return prompt+(dispatch?.text??'');});
 ipc.handle('provider:stop',async()=>true);ipc.handle('provider:decide',async()=>true);
 for(const name of ['muxboost:thread','muxboost:chat','muxboost:assist','muxboost:preview','muxboost:remember','muxboost:githubReviewPrepare','muxboost:githubReviewRun'])ipc.handle(name,async()=>{throw Error('PRIVILEGED_LISTENER_REACHED');});
 const call=(channel:string,...args:any[])=>handlers.get(channel)(event,...args);
 async function select(id:string){chosen='chat:'+id;await call('authority:pick');chosen=null;}
 await select(a.id);let generation=0;
 const view=async(id=a.id)=>call('attach:view','conversation',id,null,++generation);
 return{dir,store,one,two,a,b,authority,cross,ipc,handlers,event,sender,frame,load,save,call,view,select,
  choose:(key:string|null)=>chosen=key,batch:(ids:string[]|null)=>many=ids,allow:(v:boolean)=>allow=v,
  time:(n:number)=>clock=n,binding:()=>binding,setBinding:(patch:any)=>binding={...binding,...patch},
  pauseChooser:(p:Promise<void>)=>chooserPause=p,confirmations:()=>confirmations,sends:()=>sends,done:()=>{authority.close();rmSync(dir,{recursive:true,force:true});}};
}
test('RT01/02/03/04: unselected B corpus and mutations stay denied without navigation',async()=>{
 const f=await fixture();try{
  const before=JSON.stringify(await f.load()),v=await f.view();
  const privateCard=await conversationFile(await f.load(),f.a.id,join(f.dir,'attachments',f.one.id+'.txt'),'preview',()=>{},[f.dir]);assert.equal(privateCard.available,false);assert.equal(privateCard.text,undefined);
  await assert.rejects(()=>f.call('attach:stageFile',f.a.id,join(f.dir,'attachments',f.one.id+'.txt'),'innocent.txt',v.token),/ATTACH_PRIVATE_SOURCE/);
  for(const op of ['stat','readText','remove'])await assert.rejects(()=>f.call('attach:'+op,f.one.id,v.token),/ATTACH_OWNER/);
  await assert.rejects(()=>f.call('attach:view','conversation',f.b.id,null,2),/CONVERSATION_NOT_AUTHORIZED/);
  const listed=JSON.stringify(await f.call('project:listRecent'));for(const secret of ['B_SECRET_TRANSCRIPT','B_SECRET_DRAFT',f.one.id,f.two.id])assert.ok(!listed.includes(secret));
  await assert.rejects(()=>f.call('authority:content',f.b.id),/CONVERSATION_NOT_AUTHORIZED/);
  await assert.rejects(()=>f.call('conv:update',f.b.id,{title:'destroyed'},{epoch:f.authority.snapshot(f.event)!.epoch,revision:1}),/CONVERSATION_NOT_AUTHORIZED/);
  await assert.rejects(()=>f.call('conv:remove',f.b.id),/CONVERSATION_NOT_AUTHORIZED/);
  await assert.rejects(()=>f.call('project:remove',f.b.projectId),/PROJECT_NOT_AUTHORIZED/);
  await assert.rejects(()=>f.call('conv:reasoning',f.b.id),/CONVERSATION_NOT_AUTHORIZED/);
  await assert.rejects(()=>f.call('conv:bulkArchive',[f.b.id],true),/NATIVE_ACTION_CANCELLED/);
  assert.equal(JSON.stringify(await f.load()),before);assert.equal(f.store.readText(f.one.id),'B_CANARY_ALDER_27');
 }finally{f.done();}
});

test('NAV: direct authenticated navigation selects the exact registered chat and canonical project without a picker',async()=>{
 const f=await fixture();try{
  const old=f.authority.snapshot(f.event)!;
  const selected=await f.call('authority:navigate',f.b.id,{projectId:f.a.projectId,epoch:'forged',consent:true});
  assert.equal(selected.conversationId,f.b.id);assert.equal(selected.projectId,f.b.projectId);assert.notEqual(selected.epoch,old.epoch);
  assert.equal((await f.call('authority:content',f.b.id)).draft,'B_SECRET_DRAFT');
  await assert.rejects(()=>f.call('authority:content',f.a.id),/CONVERSATION_NOT_AUTHORIZED/);
  await f.call('authority:navigate',f.a.id);
  await assert.rejects(()=>f.call('conv:update',f.a.id,{title:'stale'},{epoch:old.epoch,revision:1}),/CONVERSATION_EPOCH_STALE/);
  assert.equal(f.confirmations(),0);assert.equal(f.sends(),0);
 }finally{f.done();}
});

test('NAV: malformed, missing and helper-frame targets cannot replace the current selection',async()=>{
 const f=await fixture();try{
  const before=f.authority.snapshot(f.event);
  for(const id of [undefined,null,{},['id'],'',42])await assert.rejects(()=>f.call('authority:navigate',id),/NAVIGATION_TARGET_INVALID/);
  await assert.rejects(()=>f.call('authority:navigate','missing'),/CONVERSATION_UNKNOWN/);
  await assert.rejects(()=>f.call('authority:draft','missing'),/PROJECT_UNKNOWN/);
  for(const channel of ['authority:navigate','authority:draft'])await assert.rejects(()=>f.handlers.get(channel)({...f.event,senderFrame:{}},f.b.id),/IPC_SENDER/);
  assert.deepEqual(f.authority.snapshot(f.event),before);
 }finally{f.done();}
});

test('NAV: global and project New Chat create only the explicitly selected draft owner',async()=>{
 const f=await fixture();try{
  const count=(await f.load()).conversations.length;
  const global=await f.call('authority:draft',null);assert.equal(global.conversationId,null);assert.equal(global.projectId,null);
  assert.equal((await f.load()).conversations.length,count);
  await assert.rejects(()=>f.call('conv:add',f.a.projectId),/DRAFT_SELECTION/);
  const project=await f.call('authority:draft',f.b.projectId);assert.equal(project.projectId,f.b.projectId);
  const view=await f.call('attach:view','draft',null,f.b.projectId,1);
  const staged=await f.call('attach:stageText',view.ownerId,'NAV_DRAFT','draft.txt',view.token);
  const chat=await f.call('conv:add',f.b.projectId);assert.equal(chat.projectId,f.b.projectId);
  assert.deepEqual(await f.call('attach:commitDraft',chat.id,view.token,[staged.id]),[staged.id]);
  await assert.rejects(()=>f.call('attach:commitDraft',chat.id,view.token),/DRAFT_ADOPTION/);
 }finally{f.done();}
});

test('NAV: direct A-B-A revokes selected-file grants; navigation never supplies sharing consent',async()=>{
 const f=await fixture();try{
  f.allow(true);f.batch([f.one.id]);await f.cross.select(f.event,'dummy-session');assert.equal(f.cross.has(),true);
  const confirmed=f.confirmations();await f.call('authority:navigate',f.b.id);await f.call('authority:navigate',f.a.id);
  assert.equal(f.cross.has(),false);assert.equal(f.store.held(f.one.id),false);assert.equal(f.confirmations(),confirmed);
  const view=await f.view();await assert.rejects(()=>f.call('attach:readText',f.one.id,view.token),/ATTACH_OWNER/);
  f.allow(false);await assert.rejects(()=>f.call('conv:remove',f.a.id),/NATIVE_ACTION_CANCELLED/);
  assert.equal(f.confirmations(),confirmed+1);assert.ok((await f.load()).conversations.some(c=>c.id===f.a.id));assert.equal(f.sends(),0);
 }finally{f.done();}
});
test('RT06/07/10/12: forged result, helper frame, cancellation, stale epoch A-B-A and reload are denied',async()=>{
 const f=await fixture();try{
  const old=f.authority.snapshot(f.event)!;
  assert.equal(await f.call('authority:pick',{conversationId:f.b.id,consent:true}),null);
  assert.equal(f.authority.snapshot(f.event)!.conversationId,f.a.id);
  await assert.rejects(()=>f.handlers.get('authority:content')({...f.event,senderFrame:{}},f.a.id),/IPC_SENDER/);
  await f.select(f.b.id);assert.equal((await f.call('authority:content',f.b.id)).conversation.messages[0].text,'B_SECRET_TRANSCRIPT');
  await f.select(f.a.id);
  await assert.rejects(()=>f.call('conv:update',f.a.id,{title:'stale'},{epoch:old.epoch,revision:1}),/CONVERSATION_EPOCH_STALE/);
  f.sender.mainFrame={};assert.throws(()=>f.authority.fence(f.authority.current({...f.event,senderFrame:f.sender.mainFrame})),/NATIVE_SELECTION|STALE/);
 }finally{f.done();}
});
test('GT03: current A edits and explicitly native-confirmed delete work; cancel has no effect',async()=>{
 const f=await fixture();try{
  const epoch=f.authority.snapshot(f.event)!.epoch;
  await f.call('conv:update',f.a.id,{title:'User title'},{epoch,revision:1});
  assert.equal((await f.load()).conversations.find(c=>c.id===f.a.id)!.title,'User title');
  await assert.rejects(()=>f.call('conv:remove',f.a.id),/CANCELLED/);
  f.allow(true);await f.call('conv:remove',f.a.id);assert.ok(!(await f.load()).conversations.some(c=>c.id===f.a.id));
  assert.ok((await f.load()).conversations.some(c=>c.id===f.b.id));
 }finally{f.done();}
});
test('GT02/03: native new draft adopts only its own staged files into its one newly minted row',async()=>{
 const f=await fixture();try{
  f.authority.revoke();await assert.rejects(()=>f.call('conv:add',f.a.projectId),/NATIVE_SELECTION/);
  f.choose('new:'+f.a.projectId);await f.call('authority:newDraft');f.choose(null);
  const v=await f.call('attach:view','draft',null,f.a.projectId,1);
  const d=await f.call('attach:stageText',v.ownerId,'NEW_DRAFT_CANARY','draft.txt',v.token);
  const c=await f.call('conv:add',f.a.projectId);
  await assert.rejects(()=>f.call('attach:commitDraft',f.b.id,v.token),/CONVERSATION_NOT_AUTHORIZED/);
  assert.equal(f.store.describe(d.id).ownerId,v.ownerId);
  assert.deepEqual(await f.call('attach:commitDraft',c.id,v.token,[d.id]),[d.id]);
  assert.equal(f.store.describe(d.id).ownerId,c.id);
  await assert.rejects(()=>f.call('attach:commitDraft',c.id,v.token),/DRAFT_ADOPTION/);
 }finally{f.done();}
});
test('GT04: admitted A run may finalize only its own message pair after navigation; Stop remains scoped',async()=>{
 const f=await fixture();try{
  const id=randomUUID(),r=f.authority.admit(f.event,f.a.id,'running-session',id);await f.select(f.b.id);
  assert.equal(await f.call('provider:stop',f.a.id,'running-session'),true);
  await assert.rejects(()=>f.call('provider:stop',f.b.id,'running-session'),/TASK_CONTROL/);
  await assert.rejects(()=>f.call('authority:saveRun',id,[{id:'bmsg',role:'assistant',text:'evil'}],1),/TASK_MESSAGE_SCOPE/);
  f.authority.settle(r);
  await f.call('authority:saveRun',id,[{id:'t'+id,role:'user',text:'prompt',state:'sent',at:new Date().toISOString()},{id:'t'+id+'-a',role:'assistant',text:'result',state:'completed',at:new Date().toISOString()}],2);
  assert.equal((await f.load()).conversations.find(c=>c.id===f.a.id)!.messages.at(-1)!.text,'result');
  assert.equal((await f.load()).conversations.find(c=>c.id===f.b.id)!.messages[0].text,'B_SECRET_TRANSCRIPT');
  await assert.rejects(()=>f.call('authority:saveRun',id,[],3),/TASK_WRITE_NOT_AUTHORIZED/);
 }finally{f.done();}
});
test('GT05/06/07 + RT11: batch reads are local-only; separate native share sends only chosen files once',async()=>{
 const f=await fixture();try{
  f.allow(true);f.batch([f.one.id,f.two.id]);const receipt=await f.call('authority:crossFiles','dummy-session');
  assert.equal(receipt.files.length,2);assert.equal(receipt.modelShared,false);assert.ok(!JSON.stringify(receipt).includes('B_CANARY'));assert.equal(f.sends(),0);assert.equal(f.confirmations(),1);
  const v=await f.view();await assert.rejects(()=>f.call('attach:remove',f.one.id,v.token),/ATTACH_OWNER/);
  await f.call('provider:conversationOpen',f.a.id);
  const sent=await f.call('provider:send',f.a.id,'dummy-session',randomUUID(),'review',[],[],{text:'FORGED'});
  assert.ok(sent.includes('B_CANARY_ALDER_27'));assert.ok(sent.includes('B_CANARY_RIVER_83'));assert.ok(!sent.includes('B_SECRET_TRANSCRIPT'));assert.ok(!sent.includes('FORGED'));
  assert.equal(f.sends(),1);assert.equal(f.confirmations(),2);assert.equal(f.cross.has(),false);assert.equal(f.store.held(f.one.id),false);
  const audit=f.cross.auditSnapshot();assert.deepEqual(audit.map(x=>x.action),['local-read','model-sharing','adapter-admission','task-finished','revoke']);
  assert.equal(audit[3].outcome,'completed');
  for(const raw of [f.a.id,f.b.id,f.one.id,'B_CANARY_ALDER_27','dummy-session','dummy-account'])assert.ok(!JSON.stringify(audit).includes(raw));
  assert.ok(audit.every(x=>typeof x.grantHash==='string'&&x.grantHash.length===64));
 }finally{f.done();}
});
test('RT05/08/09/10: share decline, altered file, navigation, expiry, destination replacement deliver zero B bytes',async()=>{
 for(const attack of ['decline','digest','navigate','expire','account','label']){
  const f=await fixture();try{
   f.allow(true);f.batch([f.one.id]);await f.cross.select(f.event,'dummy-session');
   if(attack==='decline')f.allow(false);
   if(attack==='digest')writeFileSync(join(f.dir,'attachments',f.one.id+'.txt'),'CHANGED');
   if(attack==='label'){const p=join(f.dir,'attachments',f.one.id+'.json');writeFileSync(p,JSON.stringify({...JSON.parse(readFileSync(p,'utf8')),displayName:'secret.txt'}));}
   if(attack==='expire')f.time(999999);
   if(attack==='account')f.setBinding({accountId:'wrong-account'});
   if(attack==='navigate'){await f.select(f.b.id);assert.equal(f.cross.has(),false);}
   else await assert.rejects(()=>f.cross.prepare(f.event,f.a.id,'dummy-session',randomUUID()));
   assert.equal(f.sends(),0);assert.equal(f.store.held(f.one.id),false);
  }finally{f.done();}
 }
});
test('RT08: already prepared disclosure fails at final adapter fence after Stop/revoke or frame replacement',async()=>{
 const f=await fixture();try{
  f.allow(true);f.batch([f.one.id]);await f.cross.select(f.event,'dummy-session');
  const send=await f.cross.prepare(f.event,f.a.id,'dummy-session',randomUUID());assert.ok(send);
  f.cross.revoke();await assert.rejects(send.beforeDispatch,/EXPIRED/);assert.equal(f.sends(),0);
 }finally{f.done();}
});
test('RT05: Cross-Review B/static consent and legacy siblings are rejected with zero provider calls',async()=>{
 const f=await fixture();try{
  let sent=0;
  const authority={capture:(e:any,t:any)=>f.authority.assert(e,t.conversationId),check:(e:any,p:any)=>{assert.equal(f.authority.current(e),p);f.authority.fence(p);},share:(e:any,_p:any,d:string)=>f.authority.confirm(e,'Share?',d)};
  registerInspect(f.ipc as any,{authority,providers:{adapter:()=>({connection:()=>({state:'connected'})})} as any,localTurn:async()=>{sent++;return'local result';},localReady:async()=>null,localDestination:async owner=>({providerId:'muxboost-local',sessionId:'local:'+owner,modelId:'high',generation:1}),tools:()=>({}) as any,conversationSource:async id=>{const c=(await f.load()).conversations.find(c=>c.id===id)!;return{title:c.title,projectId:null,providerLabel:'fixture',modelId:'fixture',messages:c.messages.filter((m):m is typeof m & {role:'user'|'assistant'}=>m.role!=='status')};},resolveProject:async()=>f.dir,enabled:async()=>true,busy:()=>false,isPackaged:()=>false,scratchDir:f.dir});
  const req={target:{kind:'conversation',conversationId:f.b.id},providerId:'muxboost-local',focus:'general',mode:'review'};
  await assert.rejects(()=>f.call('muxboost:inspectPrepare',req),/CONVERSATION_NOT_AUTHORIZED/);
  await assert.rejects(()=>f.call('muxboost:inspectMessages',f.b.id),/CONVERSATION_NOT_AUTHORIZED/);
  for(const name of ['thread','chat','preview','remember','githubReviewPrepare'])await assert.rejects(()=>f.call('muxboost:'+name,f.b.projectId),/PROJECT_NOT_AUTHORIZED/);
  await assert.rejects(()=>f.call('muxboost:assist',{projectId:f.a.projectId,conversationId:f.b.id}),/CONVERSATION_NOT_AUTHORIZED/);
  await f.select(f.b.id);const pre=await f.call('muxboost:inspectPrepare',req);
  const denied=await f.call('muxboost:inspectRun',{consentId:pre.consentId,consent:INSPECT_CONSENT});assert.equal(denied.status,'FAILED');assert.equal(sent,0);
  const pre2=await f.call('muxboost:inspectPrepare',req);f.allow(true);
  const allowedResult=await f.call('muxboost:inspectRun',{consentId:pre2.consentId,consent:INSPECT_CONSENT});assert.equal(allowedResult.status,'OK',JSON.stringify(allowedResult));assert.equal(sent,1);
  const pre3=await f.call('muxboost:inspectPrepare',req);await f.select(f.a.id);await f.select(f.b.id);await assert.rejects(()=>f.call('muxboost:inspectRun',{consentId:pre3.consentId,consent:INSPECT_CONSENT}));assert.equal(sent,1);
 }finally{f.done();}
});
test('GT06: real ProviderConversations -> Coordinator -> offline adapter enforces final disclosure fence',async()=>{
 const f=await fixture();let calls=0,last='';
 const yes={state:'supported' as const},scope={providerId:'codex' as const,connectionId:'dummy-c',runtimeId:'dummy-r',generation:1,accountId:'dummy-a',state:'connected' as const};
 const model={...scope,modelId:'dummy-model',displayName:'Offline dummy',isDefault:true,capabilities:{images:false}};
 const adapter:ProviderAdapter={descriptor:{id:'codex',name:'offline dummy',runtime:'synthetic',capabilities:{resume:yes,modelChange:yes,cancellation:yes,approvals:yes,usage:yes,images:yes,files:yes,commands:yes}},
  connection:()=>scope,inspect:async()=>scope,connect:async()=>scope,disconnect:async()=>{},models:async()=>[model],create:async()=>({id:randomUUID(),modelId:model.modelId}),send:async(_s,input)=>{calls++;last=input.text;return{text:'dummy result',stopped:false};},subscribe:()=>()=>{},dispose:async()=>{}};
 const coordinator=new ProviderCoordinator(new RunIdentityStore(join(f.dir,'run-identity')));coordinator.register(adapter);
 const service=new ProviderConversations(coordinator,f.load,f.save,()=>f.store);
 try{
  const c=await service.create(f.a.projectId,model),binding=await service.open(c.id);await f.select(c.id);
  let fences=0;
  await assert.rejects(()=>service.send(c.id,binding.sessionId,randomUUID(),'test',[],undefined,{text:'SYNTHETIC_SHARED_CANARY',beforeDispatch:async()=>{fences++;throw Error('DENIED_FINAL_FENCE');},finish:()=>{}}),/DENIED_FINAL_FENCE/);
  assert.equal(calls,0);assert.equal(fences,1);
  await service.send(c.id,binding.sessionId,randomUUID(),'test',[],undefined,{text:'SYNTHETIC_SHARED_CANARY',beforeDispatch:async()=>{fences++;},finish:()=>{}});
  assert.equal(calls,1);assert.equal(fences,2);assert.ok(last.includes('SYNTHETIC_SHARED_CANARY'));assert.ok(!last.includes('B_SECRET_TRANSCRIPT'));
  // Actual production registration -> ingress -> service -> coordinator -> dummy adapter.
  const cross=new TrustedCrossFiles(f.authority,f.load,()=>f.store,(owner,session)=>service.binding(owner,session));
  const handlers=new Map<string,any>(),raw:any={handle:(name:string,fn:any)=>handlers.set(name,fn)};
  const wrapped=conversationAuthorityIpc(secureIpc(raw,e=>e.sender===f.sender&&e.senderFrame===f.sender.mainFrame),f.authority,{load:f.load,save:f.save,crossFiles:cross});
  registerProviderConversationIpc(wrapped,service);
  const call=(name:string,...args:any[])=>handlers.get(name)(f.event,...args);
  await call('provider:conversationOpen',c.id);f.batch([f.one.id,f.two.id]);f.allow(true);
  const beforeB=JSON.stringify((await f.load()).conversations.find(row=>row.id===f.b.id));
  await cross.select(f.event,binding.sessionId);
  await call('provider:send',c.id,binding.sessionId,randomUUID(),'Review selected material',[],[],{text:'FORGED_TRANSPORT_CONTEXT'});
  assert.equal(calls,2);assert.ok(last.includes('B_CANARY_ALDER_27'));assert.ok(last.includes('B_CANARY_RIVER_83'));assert.ok(!last.includes('FORGED_TRANSPORT_CONTEXT'));
  assert.equal(cross.has(),false);assert.equal(JSON.stringify((await f.load()).conversations.find(row=>row.id===f.b.id)),beforeB);
  await cross.select(f.event,binding.sessionId);f.allow(false);
  await assert.rejects(()=>call('provider:send',c.id,binding.sessionId,randomUUID(),'Denied share',[],[]),/SHARE_CANCELLED/);assert.equal(calls,2);
  f.allow(true);await cross.select(f.event,binding.sessionId);await call('authority:revokeFiles');
  assert.equal(cross.has(),false);assert.equal(f.store.held(f.one.id),false);
 }finally{await coordinator.dispose();f.done();}
});

test('RT08: revoke while native batch selection is pending cannot publish a later grant',async()=>{
 const f=await fixture();try{
  f.allow(true);f.batch([f.one.id]);let release!:()=>void;f.pauseChooser(new Promise<void>(r=>release=r));
  const pending=f.cross.select(f.event,'dummy-session');
  await new Promise(r=>setImmediate(r));f.cross.revoke();release();
  await assert.rejects(()=>pending,/SELECTION_REVOKED/);
  assert.equal(f.cross.has(),false);assert.equal(f.store.held(f.one.id),false);assert.equal(f.sends(),0);
 }finally{f.done();}
});
test('GT03: draft staging drains before adoption through actual shared IPC serialization',async()=>{
 const f=await fixture();try{
  f.choose('new:'+f.a.projectId);await f.call('authority:newDraft');f.choose(null);
  const v=await f.call('attach:view','draft',null,f.a.projectId,1);
  let release!:()=>void,started!:()=>void;const entered=new Promise<void>(r=>started=r),pause=new Promise<void>(r=>release=r);
  const validate=f.store.validateForAdmission.bind(f.store);f.store.validateForAdmission=async d=>{started();await pause;return validate(d);};
  const pending=f.call('attach:stageText',v.ownerId,'RACE_SAFE_CANARY','queued.txt',v.token);await entered;
  const create=f.call('conv:add',f.a.projectId);release();const d=await pending,c=await create;
  assert.deepEqual(await f.call('attach:commitDraft',c.id,v.token,[d.id]),[d.id]);assert.equal(f.store.describe(d.id).ownerId,c.id);
 }finally{f.done();}
});

test('RT02/GT01: exact native-approved history query returns metadata only; cancel leaks no search result',async()=>{
 const f=await fixture();try{
  await assert.rejects(()=>f.call('authority:search','B_SECRET_TRANSCRIPT'),/NATIVE_SEARCH_CANCELLED/);
  f.allow(true);const rows=await f.call('authority:search','B_SECRET_TRANSCRIPT');
  assert.equal(rows.length,1);assert.equal(rows[0].id,f.b.id);
  for(const secret of ['B_SECRET_TRANSCRIPT','B_SECRET_DRAFT',f.one.id])assert.ok(!JSON.stringify(rows).includes(secret));
  assert.equal(f.authority.snapshot(f.event)!.conversationId,f.a.id);
  await assert.rejects(()=>f.call('authority:content',f.b.id),/NOT_AUTHORIZED/);
  assert.equal(f.sends(),0);
 }finally{f.done();}
});

test('native QA regression: a rejected foreign view cannot strand the current owner attachment sequence',async()=>{
 const f=await fixture();try{
  const first=await f.view();
  const own=await f.call('attach:stageText',f.a.id,'A_RECOVERY_CANARY','recovery.txt',first.token);
  await f.save(updateConversation(await f.load(),f.a.id,{attachments:[own.id]}));
  const before=JSON.stringify(await f.load());
  await assert.rejects(()=>f.view(f.b.id),/CONVERSATION_NOT_AUTHORIZED/);
  // MAIN rejects the foreign owner before AttachmentScopes sees generation 2.
  assert.equal(await f.call('attach:readText',own.id,first.token),'A_RECOVERY_CANARY');
  const recovered=await f.view();assert.equal(recovered.generation,first.generation);assert.equal(recovered.token,first.token);
  assert.equal(await f.call('attach:readText',own.id,recovered.token),'A_RECOVERY_CANARY');
  assert.equal((await f.call('attach:stat',own.id,first.token)).id,own.id);
  for(const generation of [1,2,3,0,-1,3.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1]){
   assert.equal((await f.call('attach:view','conversation',f.a.id,null,generation)).generation,first.generation);
  }
  const later=await f.call('attach:view','conversation',f.a.id,null,9);
  for(const op of ['stat','readText','remove'])await assert.rejects(()=>f.call('attach:'+op,f.one.id,later.token),/ATTACH_OWNER/);
  assert.equal(f.store.readText(f.one.id),'B_CANARY_ALDER_27');
  assert.equal(JSON.stringify(await f.load()),before);
  assert.equal(await f.call('attach:readText',own.id,later.token),'A_RECOVERY_CANARY');
 }finally{f.done();}
});
test('attachment generation gaps retain the asynchronous latest-view fence',async()=>{
 const sender={id:42,isDestroyed:()=>false},frame={},event={sender,senderFrame:frame};
 const waits:Array<()=>void>=[];
 const registry={projects:[{id:'p'}],conversations:[{id:'a',projectId:'p',attachments:[]}]};
 const scopes=new AttachmentScopes(async()=>{await new Promise<void>(r=>waits.push(r));return registry as any;},e=>e.sender===sender&&e.senderFrame===frame,undefined,(_e,kind,id)=>{assert.equal(kind,'conversation');assert.equal(id,'a');});
 const slow=scopes.open(event,'conversation','a','p',1);
 const slowDenied=assert.rejects(slow,/ATTACH_SCOPE_STALE/);
 const latest=scopes.open(event,'conversation','a','p',4);
 assert.equal(waits.length,2);
 waits[1]();const view=await latest;assert.equal(view!.generation,1);
 waits[0]();await slowDenied;
 assert.equal(scopes.visibleOwner(sender.id),'a');
 const retry=scopes.open(event,'conversation','a','p',3);waits[2]();assert.equal((await retry)!.token,view!.token);
});
