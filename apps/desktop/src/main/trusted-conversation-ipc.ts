import {requireOperation} from './operation-registry.js';
import {randomUUID,createHash} from 'node:crypto';
import {withRunIdentityReceipt} from '../../../../packages/run-identity/src/index.mjs';
import {deferRegistry,registryCommit} from './providers/secure-ipc.js';
import {disclosureHash,type ContextOrigin} from './retained-disclosure.js';
import {withConversationOperation} from './conversation-operation.js';
import {sameCrossDestination,type TrustedCrossFiles,type CrossFileDispatch} from './trusted-cross-files.js';
import {destinationFingerprint} from './disclosure-destination.js';
import type {IpcMain} from 'electron';
import {updateConversation,type ProjectRegistry} from '@muse-code-desktop/domain/projects';
import {TrustedConversationAuthority,TASK_STOP_REQUESTED,type AuthorityEvent} from './trusted-conversation-authority.js';
import {conversationListMetadata} from './conversation-api-minimization.js';

export function registryMetadata(reg:ProjectRegistry){
 return{projects:reg.projects.slice(0,5000).map(p=>({id:p.id,label:p.label,windowsPath:p.windowsPath,distro:p.distro,runtimePath:p.runtimePath,
  createdAt:p.createdAt,lastOpenedAt:p.lastOpenedAt,pinned:p.pinned,archivedAt:p.archivedAt,iconId:p.iconId,colorToken:p.colorToken})),
  conversations:conversationListMetadata(reg.conversations).map(c=>({...c,messages:[],attachments:[]})),drafts:{},draftRevisions:{}};
}
/**
 * Shared production ingress. Not a preload-only guard: all sibling registrations
 * (legacy, provider-native, local and Cross-Review) receive this same wrapper.
 */
export function conversationAuthorityIpc(ipc:IpcMain,authority:TrustedConversationAuthority,
 deps:{load:()=>Promise<ProjectRegistry>;save:(r:ProjectRegistry)=>Promise<void>;crossFiles?:TrustedCrossFiles;messageFiles?:import('./message-files.js').MessageFiles;fileAction?:(e:any,request:any,check:()=>void)=>Promise<unknown>;responseExport?:(e:any,owner:string,messageId:string,check:()=>void)=>Promise<unknown>}):IpcMain{
 const continuations=new Map<string,{selection:object;expires:number;remaining:number;operations:Set<string>}>();
 authority.onRevoke(()=>continuations.clear());
 const sessions=new Map<string,string>();
 // Exact MAIN registration result also received by the renderer. A disclosure
 // destination may omit transport fields; it is not a provider event binding.
 const providerBindings=new Map<string,import('@muse-code-desktop/shared-contracts').ProviderSessionBinding>();
 // Original registered MAIN callbacks, never an IPC-supplied callback or decision.
 const taskStops=new Map<string,(e:any,...args:any[])=>unknown>();
 const pickedFolders=new Map<number,string>();
 const ownChannels=new Set(['conv:reasoning','conv:responseRating','session:resume','provider:conversationOpen','provider:conversationModel',
  'provider:approvalGet','provider:approvalSet','provider:commands','provider:stop','provider:decide',
  'muxboost:openLocalConversation','muxboost:sendLocalConversation','muxboost:stopLocalConversation','muxboost:localApprovalPolicy','muxboost:setLocalApprovalPolicy']);
 const legacySessionChannels=new Set(['session:usage','model:list','model:select','model:contributors','approval:get','approval:set','perms:set','turn:stop','session:messages']);
 const creation=new Set(['conv:add','provider:conversationNew','muxboost:newLocalConversation']);
 const legacyLocal=new Set(['muxboost:thread','muxboost:chat','muxboost:assist','muxboost:preview','muxboost:remember','muxboost:githubReviewPrepare']);
 const a=authority;
 ipc.handle('authority:attachmentChoice',e=>a.attachmentChoice(e));
 ipc.handle('authority:crossFiles', (e,sessionId)=>{if(typeof sessionId!=='string'||!deps.crossFiles)throw Error('CROSS_FILE_UNAVAILABLE');return deps.crossFiles.select(e,sessionId);});
 ipc.handle('authority:revokeFiles',e=>{a.snapshot(e);a.invalidateDisclosures();});
 ipc.handle('authority:exportResponse',async(e,owner,messageId)=>{if(typeof owner!=='string'||typeof messageId!=='string'||messageId.length>128||!deps.responseExport)throw Error('RESPONSE_EXPORT_INPUT');const selected=a.assert(e,owner);return deps.responseExport(e,owner,messageId,()=>a.fence(selected));});
 ipc.handle('authority:messageFile',async(e,request)=>{if(!request||typeof request.owner!=='string'||typeof request.messageId!=='string'||request.messageId.length>128||typeof request.id!=='string'||!/^[a-f0-9-]{36}$/i.test(request.id)||!['stat','preview','save','reveal','open','copy'].includes(request.action)||!Number.isInteger(request.page)||request.page<1||request.page>20||!deps.fileAction)throw Error('FILE_INPUT');const selected=a.assert(e,request.owner);return deps.fileAction(e,request,()=>a.fence(selected));});
 ipc.handle('authority:state',e=>a.snapshot(e));
 ipc.handle('authority:navigate',(e,id)=>a.navigate(e,id));
 ipc.handle('authority:draft',(e,projectId)=>a.navigate(e,projectId,true));
 ipc.handle('authority:pick',(e)=>a.pick(e));
 ipc.handle('authority:newDraft',(e)=>a.pick(e,true));
 ipc.handle('authority:content',(e,id)=>a.content(e,id));
 ipc.handle('authority:suspend',e=>{a.snapshot(e);a.revoke();});
 ipc.handle('authority:search',async(e,query:unknown)=>{
  a.snapshot(e);if(typeof query!=='string'||query.length>256)throw Error('SEARCH_INPUT');
  const q=query.trim().toLowerCase();if(!q)return[];
  if(!await a.confirmSearch(e,query.trim()))throw Error('NATIVE_SEARCH_CANCELLED');
  const before=a.snapshot(e),reg=await deps.load();if(JSON.stringify(a.snapshot(e))!==JSON.stringify(before))throw Error('CONVERSATION_EPOCH_STALE');
  return conversationListMetadata(reg.conversations.filter(c=>c.title.toLowerCase().includes(q)||c.messages.some(m=>m.text.toLowerCase().includes(q))).slice(0,200));
 });
 ipc.handle('authority:saveRun',async(e,runId,messages,revision)=>{
  const finish=a.runWrite(e,runId);try{
  const p=await a.runPatch(e,runId,messages,revision),reg=await deps.load();
  const live=a.runOwner(e,runId);if(live.stopped&&(messages as any[]).some(m=>m.id==='t'+live.id+'-a'&&m.state!=='stopped'))throw Error('TASK_STOPPED_WRITE');
  const current=reg.conversations.find(c=>c.id===p.conversationId);
  if(!current)throw Error('CONVERSATION_UNKNOWN');
  // Re-merge only the two run IDs against the latest serialized registry.
  // Caller metadata never grants a file. Retain only receipts published by MAIN for these exact message IDs.
  messages=(messages as any[]).map(m=>({...m,attachmentReceipts:current.messages.find(row=>row.id===m.id)?.attachmentReceipts}));
  const ids=new Set((messages as any[]).map(m=>m.id));
  try{await deps.save(updateConversation(reg,p.conversationId,{messages:[...current.messages.filter(m=>!ids.has(m.id)),...messages]}));}catch(error){a.persistenceFailed(live);throw error;}
  a.consumeRun(p.run,(messages as any[]).some(m=>m.id==='t'+p.run.id+'-a'&&m.state==='stopped'));return{saved:true,conversationId:p.conversationId};
  }finally{finish();}
 });
 function session(e:AuthorityEvent,id:unknown){if(typeof id!=='string'||!sessions.has(id))throw Error('SESSION_NOT_AUTHORIZED');return a.assert(e,sessions.get(id)!);}
 async function admit(e:AuthorityEvent,owner:string,sessionId:string,runId:string){
  const selected=a.assert(e,owner),reg=await deps.load();a.fence(selected);
  // Supplemental migration guard for IDs saved before the durable ledger existed.
  // Unpersisted IDs from an already-exited old process cannot be reconstructed.
  const rows=reg.conversations.find(c=>c.id===owner)?.messages;
  if(!rows)throw Error('CONVERSATION_UNKNOWN');
  if(typeof runId==='string'&&rows.some(m=>typeof m.id==='string'&&(m.id.toLowerCase()==='t'+runId.toLowerCase()||m.id.toLowerCase()==='t'+runId.toLowerCase()+'-a')))throw Error('TASK_ID_REPLAY');
  return a.admit(e,owner,sessionId,runId);
 }
 return{
  handle:(channel:string,listener:(e:any,...args:any[])=>any)=>{
   requireOperation(channel);
   if(channel==='provider:stop'||channel==='turn:stop')taskStops.set(channel,listener);
   ipc.handle(channel,deferRegistry(async(e:any,...incoming:any[])=>{
    const args=structuredClone(incoming);let selected:any,run:any,createdFrom:any;let effectCheck:(()=>Promise<void>)|undefined;let disclosure:CrossFileDispatch|undefined;let dispatchSucceeded=false;
    if(channel==='project:listRecent'){a.snapshot(e);return registryCommit(ipc,channel,async()=>{a.assertSender(e);const reg=await deps.load();a.assertSender(e);return registryMetadata(reg);});}
    if(channel==='conv:update'){selected=a.write(e,args[0],args[2]);}
    const backgroundControl=['provider:stop','provider:decide','turn:stop','muxboost:stopLocalConversation','muxboost:decideLocalAction'].includes(channel);
    if(backgroundControl){const local=channel.startsWith('muxboost:');const owner=channel==='turn:stop'?undefined:channel==='muxboost:decideLocalAction'?args[0]?.localConversationId:args[0];a.taskControl(e,owner,local?'local:'+owner:channel==='turn:stop'?args[0]:args[1]);}
    if(ownChannels.has(channel)&&!backgroundControl)selected=a.assert(e,args[0]);
    if(legacySessionChannels.has(channel)&&!backgroundControl)selected=session(e,args[0]);
    if(channel==='provider:context'||channel==='provider:models'&&args[1])selected=session(e,args[1]);
    if(channel==='perms:get'&&args[0])selected=session(e,args[0]);

    if(channel==='project:add'&&pickedFolders.get(e.sender.id)!==args[0])throw Error('NATIVE_PROJECT_PICK_REQUIRED');
    if(channel==='provider:commandResolve')selected=a.assert(e,args[0]?.context?.conversationId);
    if(channel==='attach:view'){
     if(args[0]==='conversation')selected=a.assert(e,args[1]);
     if(args[0]==='draft')selected=a.draft(e,args[2]);
    }
    if(creation.has(channel))createdFrom=a.draft(e,args[0]);
    if(channel==='session:new')throw Error('USE_TRUSTED_CONVERSATION_RESUME: Open a conversation from the native selector.');
    if(channel==='project:probe')selected=a.project(e,args[0]);
    if(channel==='project:update'||channel==='project:remove'){
     selected=a.project(e,args[0]);const reg=await deps.load();a.fence(selected);
     const p=reg.projects.find(p=>p.id===args[0]);if(!p)throw Error('PROJECT_UNKNOWN');
     if(channel==='project:remove'||Object.hasOwn(args[1]??{},'archivedAt')||Object.hasOwn(args[1]??{},'windowsPath')){
      const count=reg.conversations.filter(c=>c.projectId===p.id).length;
      if(!await a.confirm(e,channel==='project:remove'?'Remove this project?':'Change this project?',`${p.label}\n${count} conversations\n${channel==='project:remove'?'Conversation records may be removed. Original project files are not deleted.':'Requested changes: '+JSON.stringify(args[1])}`))throw Error('NATIVE_ACTION_CANCELLED');
     }
    }
    if(channel==='attach:commitDraft')selected=a.assert(e,args[0]);
    if(channel==='conv:remove'){
     selected=a.assert(e,args[0]);const reg=await deps.load();a.fence(selected);const c=reg.conversations.find(c=>c.id===args[0]);
     if(!c||!await a.confirm(e,'Delete this conversation?',`${c.title}\n${c.messages.length} stored messages. This removes its saved history and draft.`))throw Error('NATIVE_ACTION_CANCELLED');
    }
    if(channel==='conv:bulkArchive'){
     selected=a.current(e);const reg=await deps.load(),ids=args[0];a.fence(selected);
     if(typeof args[1]!=='boolean'||!Array.isArray(ids)||ids.length<1||ids.length>30||new Set(ids).size!==ids.length||ids.some(id=>!reg.conversations.some(c=>c.id===id)))throw Error('CONVERSATION_NOT_AUTHORIZED');
     const targets=reg.conversations.filter(c=>ids.includes(c.id));
     if(!await a.confirm(e,args[1]===true?'Archive these conversations?':'Restore these archived conversations?',
      `${targets.length} conversations\n${targets.slice(0,30).map(c=>c.title).join('\n')}${targets.length>30?'\nAdditional targets omitted: cancel and use a smaller batch to inspect all titles.':''}`))throw Error('NATIVE_ACTION_CANCELLED');
     // Exact MAIN-resolved rows/effect, rechecked inside the short commit queue.
     const digest=(rows:unknown)=>createHash('sha256').update(JSON.stringify(rows)).digest('hex'),approved=digest(targets);
     args[0]=targets.map(c=>c.id);
     effectCheck=async()=>{const latest=await deps.load();a.fence(selected);if(digest(latest.conversations.filter(c=>args[0].includes(c.id)))!==approved)throw Error('BULK_TARGET_CHANGED');};
    }
    if(channel==='muxboost:conversationMeta'){a.snapshot(e);/* counts only, never message bodies */}
    if(channel==='muxboost:prepareTurn'||channel==='muxboost:refreshVisibleTurn')selected=a.assert(e,args[0]?.conversationId);
    if(legacyLocal.has(channel)){
     const project=channel==='muxboost:assist'?args[0]?.projectId:args[0];selected=a.project(e,project);
     if(!selected.conversationId)throw Error('CONVERSATION_REQUIRED');
     if(channel==='muxboost:assist'&&args[0]?.conversationId!==undefined&&args[0].conversationId!==selected.conversationId)throw Error('CONVERSATION_NOT_AUTHORIZED');
    }
    if(channel==='muxboost:githubReviewRun')selected=a.current(e);
    if(channel==='muxboost:inspectMessages')selected=a.assert(e,args[0]);
    if(channel==='muxboost:inspectPrepare'){
     const t=args[0]?.target;selected=t?.conversationId?a.assert(e,t.conversationId):a.project(e,t?.projectId);
    }
    // inspectRun gets an additional native destination decision inside inspect.ts.
    if(channel==='muxboost:inspectRun')selected=a.current(e);
    if(channel==='provider:stop'||channel==='turn:stop'||channel==='muxboost:stopLocalConversation')a.invalidateDisclosures();
    if(channel==='provider:conversationModel'||channel==='conv:reasoning'||channel==='provider:disconnect'||channel==='provider:signOut'||channel==='model:select'||channel==='provider:connect'||channel==='provider:runtimePick'||channel==='provider:setup'){a.invalidateDisclosures(); // Recipient changes never extend continuation authority.
    }
    if(channel==='muxboost:sendLocalConversation'||channel==='muxboost:chat'){
     selected=selected??a.assert(e,args[0]);run=await admit(e,selected.conversationId,'local:'+selected.conversationId,randomUUID());
    }
    if(channel==='provider:send'){selected=a.assert(e,args[0]);session(e,args[1]);run=await admit(e,args[0],args[1],args[2]);}

    if(channel==='turn:send'){selected=session(e,args[0]);run=await admit(e,selected.conversationId,args[0],args[4]);}
    const shortMutation=creation.has(channel)||['conv:update','conv:remove','conv:bulkArchive','conv:reasoning','conv:responseRating','project:add','project:update','project:remove','attach:commitDraft'].includes(channel);
    const disclosureLive=a.disclosureGuard();
    let finishOperation=()=>{};
    let entered=false,stopBinding:import('./disclosure-destination.js').CrossDestination|undefined;
    const providerStopBinding=channel==='provider:send'?providerBindings.get(run?.sessionId):undefined;
    let stopCancellation:Promise<unknown>|undefined,stopWritesConfirmed=true,invocationFinished=false;
    // MAIN's exact transport-release fact, rather than listener entry or callback
    // success, proves pre-dispatch containment. A pending session-wide callback
    // cannot be abandoned: its late work could otherwise affect a subsequent run.
    const cancellationSafe=()=>!!run&&a.stoppedRunContained(run);
    const settleStopped=()=>{if(invocationFinished&&cancellationSafe()&&stopWritesConfirmed)a.settle(run);};
    const nativeStop=async()=>{
     if(!run||!['provider:send','turn:send'].includes(channel))throw Error('TASK_CONTROL_NOT_AUTHORIZED');
     if(run.stopped)return;
     a.fence(selected);disclosureLive();
     const stopChannel=channel==='provider:send'?'provider:stop':'turn:stop',stop=taskStops.get(stopChannel);
     if(!stop||!stopBinding||!deps.crossFiles)throw Error('TASK_STOP_UNAVAILABLE');
     const binding=await deps.crossFiles.destination(selected.conversationId,run.sessionId);
     a.fence(selected);disclosureLive();
     if(!sameCrossDestination(binding,stopBinding)||a.taskControl(e,selected.conversationId,run.sessionId)!==run)throw Error('TASK_CONTROL_NOT_AUTHORIZED');
     if(!entered&&channel==='provider:send'){
      if(!providerStopBinding||providerBindings.get(run.sessionId)!==providerStopBinding||sessions.get(run.sessionId)!==selected.conversationId||
       (['providerId','sessionId','modelId','connectionId','accountId','runtimeSessionId','runtimeId','generation'] as const).some(k=>binding[k]!==undefined&&binding[k]!==providerStopBinding[k]))throw Error('TASK_STOP_BINDING_UNAVAILABLE');
     }
     a.requestTaskStop(e,run.id);
     run.cancellation='pending';
     // The real stop callback aborts the coordinator synchronously before its first await.
     // Do not await remote cancellation here: dispatch must unwind so the coordinator can settle.
     try{stopCancellation=Promise.resolve(channel==='provider:send'?stop(e,selected.conversationId,run.sessionId):stop(e,run.sessionId));}
     catch(error){stopCancellation=Promise.reject(error);}
     void stopCancellation.then(()=>{run.cancellation='confirmed';settleStopped();},()=>{run.cancellation='rejected';settleStopped();});
     // Cancellation must happen even if storage stalls. Drain already-started
     // writes before normal terminal publication; a timeout is unconfirmed storage,
     // never permission to admit another task. Actual late completion releases it.
     stopWritesConfirmed=false;
     void Promise.all([...run.writes]).then(()=>{stopWritesConfirmed=true;settleStopped();});
     try{await a.drainRunWrites(run);stopWritesConfirmed=true;}catch{console.warn('TASK_STOP_PERSISTENCE_UNCONFIRMED');}
     if(!entered){
      if(channel==='provider:send'){
       // No coordinator run exists: this is the admitted MAIN task's first and only event.
       // Sequence1 is run-local, not a claimed coordinator-global ordinal.
       e.sender.send('provider:event',{type:'completed',binding:providerStopBinding!,runId:run.id,sequence:1,text:'',stopped:true});
      }else e.sender.send('turn:event',{type:'stopped',sessionId:run.sessionId,turnId:run.id});
     }
    };
    try{
     if(selected)a.fence(selected);
     if(run&&deps.crossFiles&&['provider:send','turn:send'].includes(channel))stopBinding=structuredClone(await deps.crossFiles.destination(selected.conversationId,run.sessionId));
     if(deps.crossFiles?.has()&&run&&['provider:send','turn:send','muxboost:chat','muxboost:sendLocalConversation'].includes(channel)){
      disclosure=await deps.crossFiles.prepare(e,selected.conversationId,run.sessionId,run.id);
     }
     if(channel==='provider:send')args[6]=disclosure;
     if(channel==='turn:send')args[5]=disclosure;
     let filesAccepted=false;
     const fileIds:readonly string[]=channel==='provider:send'?args[4]??[]:channel==='turn:send'?args[2]??[]:[];
     let consumed=false;const approvedDestinations=new Map<string,ContextOrigin>();let pendingReview:{key:string;text:string}|undefined;let reviewAuthorized=false,reviewDispatched=false;
     const covers=(approved:ContextOrigin|undefined,next:ContextOrigin)=>!!approved&&(!next.unknown||approved.unknown)&&next.materials.every(m=>approved.materials.includes(m));let reviewVerify:(()=>Promise<void>)|undefined;let reviewDestination:import('./trusted-cross-files.js').CrossDestination|undefined;
     let dispatchFailure:unknown;const operationId=randomUUID(),cleanMemoryPayloads=new Set<string>();
     let origin:ContextOrigin={materials:[],unknown:false};
     type Admission={id:string;destination:unknown;origin:ContextOrigin;payload:unknown;stateless:boolean;attempt?:string};
     const destinations=new Map<string,Map<string,Admission>>();
     const inputText=channel==='provider:send'?args[3]:channel==='turn:send'?args[1]:channel==='muxboost:chat'||channel==='muxboost:sendLocalConversation'?args[1]:undefined;
     const checkMemory=async(turn?:{user:{text:string};assistant:{text:string}})=>{
      if(run&&(run.settled||run.stopped))throw Error('TASK_CONTROL_NOT_AUTHORIZED');
      a.fence(selected);if(channel==='muxboost:remember')return;
      const provenance=turn&&deps.crossFiles&&selected.conversationId?await deps.crossFiles.retained.memoryOrigin(selected.conversationId,turn.user.text,turn.assistant.text):deps.crossFiles&&selected.conversationId?await deps.crossFiles.retained.memoryOrigin(selected.conversationId,'',''):origin;
      a.fence(selected);if(provenance.unknown||provenance.materials.length||disclosure)throw Error('FOREIGN_CONTEXT_MEMORY_PAUSED: This turn contains foreign or unverified derived context. Use a verified clean turn or explicitly Remember a selected user message; existing memory is unchanged.');
     };
     const dispatch=async(destination:unknown,context?:{payload:unknown;stateless?:boolean;freshSession?:boolean})=>{
      if(dispatchFailure)throw dispatchFailure;
      if(run?.settled)throw Error('TASK_CONTROL_NOT_AUTHORIZED');
      try{
      if(reviewDispatched)throw Error('INSPECT_ONE_TURN_ONLY');
      disclosureLive();const suppliedDestination=destinationFingerprint(destination);await reviewVerify?.();disclosureLive();
      // Legacy Host owns the live SDK session/model; MAIN supplies its actual current account binding.
      if(channel==='turn:send'&&deps.crossFiles){
       const actual=destination as import('./trusted-cross-files.js').CrossDestination;
       const live=await deps.crossFiles.destination(selected.conversationId,run.sessionId);
       if(actual.providerId!==live.providerId||actual.sessionId!==live.sessionId||actual.modelId!==live.modelId||actual.runtimeSessionId!==live.runtimeSessionId||actual.sessionGeneration!==live.sessionGeneration||(['connectionId','accountId','runtimeId','generation'] as const).some(k=>actual[k]!==undefined&&actual[k]!==live[k]))throw Error('CROSS_FILE_DESTINATION_CHANGED');
       destination=live;
      }
      if(deps.crossFiles&&(run||reviewDestination)){
       const actual=destination as import('./trusted-cross-files.js').CrossDestination;
       const live=reviewDestination??await deps.crossFiles.destination(selected.conversationId,run.sessionId);
       if(actual.providerId===live.providerId&&actual.sessionId===live.runtimeSessionId&&actual.modelId===live.modelId&&actual.sessionGeneration!==undefined&&actual.sessionGeneration===live.sessionGeneration){if((['connectionId','accountId','runtimeId','generation'] as const).some(k=>actual[k]!==undefined&&actual[k]!==live[k]))throw Error('CROSS_FILE_DESTINATION_CHANGED');destination=live;}
       disclosureLive();
      }
      if(disclosure&&!approvedDestinations.has(destinationFingerprint(destination))){
       const actual=destination as any,intended=disclosure.destination as any;
       const same=intended&&actual&&sameCrossDestination(intended,actual);
       if(!same&&!await a.confirm(e,'Share this task context with this additional recipient?',
        'Exact destination: '+JSON.stringify(destination)+'\nSelected files and derived answers may be included. This authorizes only this task, not future reuse.'))throw Error('CROSS_FILE_RECIPIENT_CANCELLED');
      }
      if(disclosure){if(!consumed){await disclosure.beforeDispatch();consumed=true;}else await disclosure.check?.();}
      const key=destinationFingerprint(destination),owner=selected?.conversationId;
      const p=context?.payload as any;
      const exactReview=!!pendingReview&&pendingReview.key===key&&(Array.isArray(p)?p.length===1&&p[0]?.type==='text'&&p[0].text===pendingReview.text&&Object.keys(p[0]).every(k=>['type','text'].includes(k)):p&&p.text===pendingReview.text&&p.readOnlyReview===true&&Object.keys(p).every(k=>['text','readOnlyReview'].includes(k)));
      if(pendingReview?.key===key&&!exactReview)throw Error('INSPECT_PAYLOAD_CHANGED');
      const payload=context?.payload,stateless=context?.stateless===true;
      const admissionId=disclosureHash(randomUUID());let admission:Admission={id:admissionId,destination,origin:{materials:[],unknown:false},payload,stateless};
      let continuationCheck=()=>{};
      if(owner&&deps.crossFiles){
       const retained=deps.crossFiles.retained;
       const next=context&&cleanMemoryPayloads.has(disclosureHash(context.payload))?{materials:[],unknown:false}:await retained.contextOrigin(owner,destination,payload,stateless,context?.freshSession===true);
       disclosureLive();
       const included=disclosure?.includedMaterials?.(payload)??[];
       const current:ContextOrigin={materials:[...new Set([...next.materials,...included])],unknown:next.unknown||!!disclosure&&(included.length!==(disclosure.materials?.length??0))};
       origin={materials:[...new Set([...origin.materials,...current.materials])],unknown:origin.unknown||current.unknown};
       admission={id:admissionId,destination,origin:current,payload,stateless};
       if((next.materials.length||next.unknown)&&!covers(approvedDestinations.get(key),next)&&!exactReview){
        const scope=disclosureHash([owner,key,next]);for(const [k,v]of continuations)if(v.expires<=a.time())continuations.delete(k);const existing=continuations.get(scope);a.fence(selected);disclosureLive();
        if(!existing||existing.selection!==selected||existing.expires<=a.time()||(!existing.operations.has(operationId)&&existing.remaining<=0)){
         continuations.delete(scope);
         const decision=await a.confirm(e,'Continue this exact session with retained foreign context?',
          'Recipient: '+JSON.stringify(destination)+'\nMaterial fingerprints: '+origin.materials.join(', ')+'\n'+(origin.unknown?'Context provenance is uncertain, including legacy or derived history.\n':'')+
          'Authorize at most 8 operations within 15 minutes for this exact recipient, model, runtime session and selected conversation. This includes existing retained context; it does not authorize new files, other recipients or durable memory. Stop, native selection, reload or recipient change revokes this permission. Restart requires a new decision. Previously sent bytes cannot be retracted. Cancel sends nothing. A clean remote session cannot be certified here; use a new trusted conversation for clean work.',
          {task:['provider:send','turn:send'].includes(channel)&&!!run&&a.canStopTask(e,run.id)});
         if(decision==='stop')throw TASK_STOP_REQUESTED;
         if(!decision)throw Error('RETAINED_CONTEXT_SHARE_CANCELLED');
         a.fence(selected);disclosureLive();if(disclosureHash(await retained.contextOrigin(owner,destination,payload,stateless,context?.freshSession===true))!==disclosureHash(next))throw Error('CONTEXT_CHANGED_DURING_CONSENT');disclosureLive();if(continuations.size>=128)throw Error('CONTINUATION_LIMIT');continuations.set(scope,{selection:selected,expires:Math.min(a.time()+900000,selected.expiresAt),remaining:8,operations:new Set()});
        }
        const allowed=continuations.get(scope)!;continuationCheck=()=>{disclosureLive();a.fence(selected);if(continuations.get(scope)!==allowed||allowed.selection!==selected||allowed.expires<=a.time())throw Error('CONTINUATION_REVOKED_OR_EXPIRED');};continuationCheck();if(!allowed.operations.has(operationId)){allowed.remaining--;allowed.operations.add(operationId);}
       }
       // Final admission is an attempt. Only a separate real transport return records acknowledgement.
       if(admission.origin.materials.length||admission.origin.unknown)admission.attempt=await retained.attempt(owner,destination,admission.origin);
       a.fence(selected);disclosureLive();continuationCheck();
      }
      const queue=destinations.get(suppliedDestination)??new Map<string,Admission>();queue.set(admissionId,admission);destinations.set(suppliedDestination,queue);
      const prior=approvedDestinations.get(key);approvedDestinations.set(key,{materials:[...new Set([...(prior?.materials??[]),...admission.origin.materials])],unknown:!!prior?.unknown||admission.origin.unknown});if(pendingReview?.key===key)pendingReview=undefined;disclosureLive();
      if(!run)a.fence(selected);else a.dispatchRun(e,run);
      if(run&&!filesAccepted&&deps.messageFiles&&['provider:send','turn:send'].includes(channel)){
       const receipt=await deps.messageFiles.accept(selected.conversationId,run.id,inputText??'',fileIds,()=>{a.runOwner(e,run.id);a.fence(selected);if(run.stopped)throw TASK_STOP_REQUESTED;});filesAccepted=true;
       e.sender.send('files:event',{type:'accepted',...receipt});
      }
      if(reviewAuthorized)reviewDispatched=true;return admissionId;
      }catch(error){
       if(error===TASK_STOP_REQUESTED)await nativeStop();
       // A service fallback cannot retry a declined or invalidated disclosure in this operation.
       dispatchFailure=error;throw error;
      }
     };
     const invoke=async()=>{
      // Deferred registry work must still belong to the current MAIN frame.
      a.assertSender(e);
      if(selected)a.fence(selected);if(createdFrom)a.fence(createdFrom);await effectCheck?.();
      a.assertSender(e);
      if(run?.stopped)throw TASK_STOP_REQUESTED;
      if(shortMutation)finishOperation=a.operation();
      entered=true;
      if(run)a.enterRun(run);
      // MAIN-only local-original context. Never forward a renderer's fifth argument.
      // Existing run ownership deliberately permits background completion; originals
      // additionally require this exact current selection and disclosure epoch.
      if(channel==='muxboost:sendLocalConversation') {
       args.length=4;
       args[4]={owner:selected.conversationId,projectId:selected.projectId,epoch:selected.epoch,
        check:()=>{a.fence(selected);disclosureLive();a.runOwner(e,run.id);if(run.stopped||run.settled)throw Error('LOCAL_SUBMISSION_STALE');}} satisfies import('./muxboost/main-chat.js').LocalOriginalAuthority;
      }
      const invokeListener=()=>channel==='attach:commitDraft'?a.adoptDraft(e,args[0],()=>listener(e,...args)):listener(e,...args);
      return run?withRunIdentityReceipt(run.identityReceipt,invokeListener,{sessionId:run.sessionId,owner:run.selection.conversationId??''}):invokeListener();
     };
     const review=async(destination:import('./trusted-cross-files.js').CrossDestination,reviewRun:string,detail:string,verify:()=>Promise<void>,text?:string)=>{
      if(reviewAuthorized)throw Error('INSPECT_ONE_TURN_ONLY');
      a.fence(selected);disclosureLive();await verify();disclosureLive();
      disclosure=await deps.crossFiles?.prepareFor(e,selected.conversationId,reviewRun,destination,verify,detail);
      const expectedText=typeof text==='string'?text+(disclosure?.text?'\n\n'+disclosure.text:''):undefined;
      const provenance=expectedText!==undefined&&deps.crossFiles?await deps.crossFiles.retained.contextOrigin(selected.conversationId,destination,{text:expectedText},false):undefined;disclosureLive();
      if((!disclosure||expectedText!==undefined)&&!await a.confirm(e,expectedText===undefined?'Share this evidence for one review?':'Share this exact evidence for one review?',detail+'\nOutgoing text binding: '+(expectedText===undefined?'normal retained-context admission still required':disclosureHash(expectedText))+'\nIncluded/derived material fingerprints: '+(provenance?.materials.join(', ')||'none proven')+'\n'+(provenance?.unknown?'Outgoing context provenance is uncertain; this decision covers only the exact evidence text, not any additional history.':'Previously shared context may remain in saved answers.')))throw Error('INSPECT_NATIVE_SHARE_CANCELLED');
      a.fence(selected);disclosureLive();await verify();disclosureLive();reviewVerify=verify;reviewDestination=destination;reviewAuthorized=true;if(expectedText!==undefined)pendingReview={key:destinationFingerprint(destination),text:expectedText};return disclosure?.text??'';
     };
     const work=()=>registryCommit(ipc,channel,invoke);
     const result=selected?await withConversationOperation({owner:selected.conversationId,project:selected.projectId,route:channel,
      check:()=>{if(run?.stopped)throw TASK_STOP_REQUESTED;if(run?.settled)throw Error('TASK_CONTROL_NOT_AUTHORIZED');if(run)a.runOwner(e,run.id);else a.fence(selected);},
      confirm:(message,detail)=>a.confirm(e,message,detail),
      fileOutputs:async(scope,receipt,baseline,complete)=>{if(!run||scope.taskId!==run.id||scope.conversationId!==selected.conversationId||!deps.messageFiles)return;const files=await deps.messageFiles.registerOutputs(scope,receipt,baseline,complete,()=>{a.runOwner(e,run.id);});if(files.length)e.sender.send('files:event',{type:'generated',owner:selected.conversationId,runId:run.id,messageId:'t'+run.id+'-a',receipts:files});},
      recoverFiles:async()=>{if(filesAccepted&&run&&deps.messageFiles){await deps.messageFiles.recover(selected.conversationId,fileIds,inputText??'',()=>{a.runOwner(e,run.id);});e.sender.send('files:event',{type:'recovered',owner:selected.conversationId,runId:run.id,ids:fileIds});}},
      dispatch,review,foreignText:()=>disclosure?.text??'',
      commit:work=>registryCommit(ipc,'conv:update',async()=>{if(run)a.runOwner(e,run.id);else a.fence(selected);const finish=run?()=>{}:a.operation();try{return await work();}finally{finish();}}),
      durable:checkMemory,
      memoryPayload:async(turn,payload)=>{await checkMemory(turn);cleanMemoryPayloads.add('messages:'+disclosureHash(payload));},
      certifyMemoryRequest:async(payload:any)=>{if(channel==='muxboost:refreshVisibleTurn'&&cleanMemoryPayloads.has('messages:'+disclosureHash(payload?.messages))&&!payload.tools&&!payload.tool_choice){a.fence(selected);cleanMemoryPayloads.add(disclosureHash(payload));}},
      acknowledged:async(destination,text,receipt)=>{if(!selected?.conversationId||!deps.crossFiles)return;
       if(run?.stopped)return;
       try{
        const queue=destinations.get(destinationFingerprint(destination));
        const admission=receipt?queue?.get(receipt):queue?.size===1?queue.values().next().value:undefined;
        if(!admission)return;queue!.delete(admission.id);
        if(admission.attempt)await deps.crossFiles.retained.acknowledge(selected.conversationId,admission.destination,admission.attempt);
        if(typeof text==='string'&&typeof inputText==='string')await deps.crossFiles.retained.output(selected.conversationId,inputText,text,admission.origin,admission.payload,admission.stateless);
       }catch{
        // A completed transport must not become retryable due to a receipt write. The pre-send
        // uncertain record remains; absent clean proof cannot authorize later tainted memory.
        origin={...origin,unknown:true};console.warn('CONTEXT_PROVENANCE_RECEIPT_UNAVAILABLE');
       }
      },
     },work):await work();
     if(createdFrom){a.created(e,createdFrom,result);}
     if(channel==='project:pickFolder'&&typeof result==='string')pickedFolders.set(e.sender.id,result);
     if(channel==='project:add'){pickedFolders.delete(e.sender.id);a.projectCreated(e,result.id);}
     if(channel==='provider:conversationOpen'||channel==='provider:conversationModel'){
      if(selected)a.fence(selected);const b=result.binding??result;sessions.set(b.sessionId,args[0]);providerBindings.set(b.sessionId,structuredClone(b));
     }
     if(channel==='session:resume'&&result?.ok){if(selected)a.fence(selected);sessions.set(result.sessionId,args[0]);}
     if(channel==='conv:remove'){a.revoke();selected=undefined;}
     if(selected&&!run&&!['provider:stop','turn:stop','provider:decide','muxboost:stopLocalConversation'].includes(channel))a.fence(selected);
     dispatchSucceeded=!run?.stopped;return result;
    }catch(error){
     if(error!==TASK_STOP_REQUESTED)throw error;
     await nativeStop();
     // Existing renderer catches every invoke rejection as Failed. The terminal event is
     // the established Stop contract; resolve void, never expose the private discriminator.
     return undefined;
    }finally{
     if(stopCancellation){let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([stopCancellation,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('TASK_STOP_TIMEOUT')),5000);})]);}catch{console.warn('TASK_STOP_CANCELLATION_UNCONFIRMED');}finally{if(timer)clearTimeout(timer);}}
     disclosure?.finish(dispatchSucceeded?'completed':'failed');finishOperation();
     // An uncertain cancellation retains the session admission lock, never cancels a later run.
     invocationFinished=true;
     if(run)a.finishRun(run);
     if(run&&(!run.stopped||cancellationSafe()&&stopWritesConfirmed))a.settle(run);
    }
   }));
  },
 } as IpcMain;
}
