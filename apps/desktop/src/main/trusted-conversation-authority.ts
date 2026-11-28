import {randomUUID,createHash} from 'node:crypto';
import {getDefaultRunIdentityStore,revokeRunIdentityReceipt,type RunIdentityStore,type RunIdentityReceipt} from '../../../../packages/run-identity/src/index.mjs';
import type {ProjectRegistry,ConversationEntry} from '@muse-code-desktop/domain/projects';
import type {ChatMessage} from '@muse-code-desktop/shared-contracts';

export interface NativeAuthorityOption {label:string;key:string;group?:string}
export interface NativeAuthoritySurface {
 choose(options:readonly NativeAuthorityOption[]):Promise<string|null>;
 chooseMany(options:readonly NativeAuthorityOption[]):Promise<string[]|null>;
 confirm(message:string,detail:string):Promise<boolean>;
 confirmTask?(message:string,detail:string):Promise<boolean|'stop'>;
 flush():Promise<void>;
 resume():void;
 cancelPending?():void;
}
export interface AuthorityEvent {sender:any;senderFrame:any}
export interface ConversationSelection {conversationId:string|null;projectId:string|null;epoch:string;expiresAt:number}
type Selection=ConversationSelection&{sender:any;frame:any};
type Run={selection:Selection;id:string;sessionId:string;revision:number;expiresAt:number;settled:boolean;stopped:boolean;saved?:boolean;settlingWrites?:boolean;cancellation?:'pending'|'confirmed'|'rejected';dispatchPhase:'not-entered'|'listener-entered'|'dispatch-started';invocationFinished:boolean;persistenceFailures:number;identityReceipt:RunIdentityReceipt;writes:Set<Promise<void>>};
/** MAIN-private identity: a renderer string/error can never request native Stop. */
export const TASK_STOP_REQUESTED=Symbol('TASK_STOP_REQUESTED');
const LIFE=12*60*60*1000;
const noProject=(id:string|null)=>!id||id==='no-project'||id==='muxboost-no-project'?null:id;
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * MAIN authority. Authenticated navigation requests identify an existing target;
 * MAIN resolves its owner and issues the epoch. Navigation never authorizes
 * disclosure. Native consent/results remain MAIN-only dependencies.
 */
export class TrustedConversationAuthority {
 private selection?:Selection;
 private choosing=false;
 private adoption?:{selection:Selection;origin:Selection;projectId:string|null};
 private adopting=false;
 private transition=false;
 private operations=new Set<Promise<void>>();
 private runs=new Map<string,Run>();
 private revision=0;
 private disclosureRevision=0;
 private disclosureTransition=false;
 private listeners=new Set<()=>void>();
 constructor(private load:()=>Promise<ProjectRegistry>,private native:NativeAuthoritySurface,
   private valid:(e:AuthorityEvent)=>boolean,private now=()=>Date.now(),private identityStore?:RunIdentityStore){}
 private sender(e:AuthorityEvent){if(!e?.senderFrame||!this.valid(e)||e.sender?.isDestroyed?.())throw Error('IPC_SENDER');}
 /** MAIN-only dispatch check; does not navigate, grant consent or revoke a selection. */
 assertSender(e:AuthorityEvent):void {this.sender(e);}
 time(){return this.now();}
 onRevoke(fn:()=>void){this.listeners.add(fn);return()=>this.listeners.delete(fn);}
 /** MAIN-only revocation lane. Existing run persistence stays scoped to its admitted owner. */
 invalidateDisclosures(){this.disclosureRevision++;this.native.cancelPending?.();for(const fn of this.listeners)fn();}
 disclosureGuard(){const revision=this.disclosureRevision;return()=>{if(this.disclosureTransition||revision!==this.disclosureRevision)throw Error('CONVERSATION_DISCLOSURE_REVOKED');};}
 revoke(){this.adoption=undefined;this.selection=undefined;this.invalidateDisclosures();}
 close(){this.revoke();
  // UI teardown is not completion/cancellation proof. Preserve every active
  // admission so reload cannot overlap an old invocation or callback.
  for(const[id,run]of this.runs)if(run.settled&&!run.writes.size)this.runs.delete(id);
 }
 current(e:AuthorityEvent):Selection {
  this.sender(e);if(this.transition)throw Error('NATIVE_SELECTION_IN_PROGRESS');const s=this.selection;
  if(!s||s.sender!==e.sender||s.frame!==e.senderFrame||s.expiresAt<=this.now()){this.revoke();throw Error('CONVERSATION_NATIVE_SELECTION_REQUIRED');}
  return s;
 }
 snapshot(e:AuthorityEvent):ConversationSelection|null {this.sender(e);try{const s=this.current(e);return{conversationId:s.conversationId,projectId:s.projectId,epoch:s.epoch,expiresAt:s.expiresAt};}catch{return null;}}
 assert(e:AuthorityEvent,id:unknown,epoch?:unknown):Selection {
  const s=this.current(e);if(typeof id!=='string'||s.conversationId!==id)throw Error('CONVERSATION_NOT_AUTHORIZED');
  if(epoch!==undefined&&epoch!==s.epoch)throw Error('CONVERSATION_EPOCH_STALE');
  return s;
 }
 fence(s:Selection){if(!this.valid({sender:s.sender,senderFrame:s.frame})||this.selection!==s||s.expiresAt<=this.now()||s.sender.isDestroyed?.()||s.sender.mainFrame!==s.frame)throw Error('CONVERSATION_EPOCH_STALE');}
 project(e:AuthorityEvent,id:unknown){const s=this.current(e);if((id!==null&&typeof id!=='string')||noProject(id as string|null)!==s.projectId)throw Error('PROJECT_NOT_AUTHORIZED');return s;}
 private commit(e:AuthorityEvent,id:string|null,projectId:string|null){
  this.sender(e);this.revoke();this.revision=0;
  this.selection={sender:e.sender,frame:e.senderFrame,conversationId:id,projectId:noProject(projectId),epoch:randomUUID(),expiresAt:this.now()+LIFE};
  return this.snapshot(e)!;
 }
 private async changeSelection(e:AuthorityEvent,old:Selection|undefined,frame:any,
   target:(reg:ProjectRegistry)=>{conversationId:string|null;projectId:string|null}){
  this.sender(e);if(e.sender.mainFrame!==frame||this.selection!==old)throw Error('CONVERSATION_EPOCH_STALE');
  // Both direct navigation and explicit native picking revoke disclosure before
  // flushing the old draft. No consent, recipient binding or file grant is copied.
  this.disclosureTransition=true;this.invalidateDisclosures();
  await this.native.flush();this.sender(e);if(e.sender.mainFrame!==frame||this.selection!==old)throw Error('CONVERSATION_EPOCH_STALE');
  this.transition=true;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{await Promise.race([Promise.all([...this.operations]),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('SELECTION_DRAIN_TIMEOUT')),5000);})]);}finally{if(timer)clearTimeout(timer);}
  const latest=await this.load();this.sender(e);if(e.sender.mainFrame!==frame||this.selection!==old)throw Error('CONVERSATION_EPOCH_STALE');
  const selected=target(latest);this.transition=false;
  return this.commit(e,selected.conversationId,selected.projectId);
 }
 /** Ordinary navigation, through the same authenticated sender/frame and transaction as the picker. */
 async navigate(e:AuthorityEvent,id:unknown,draft=false):Promise<ConversationSelection>{
  this.sender(e);
  if((typeof id!=='string'||!id.length||id.length>256)&&!(draft&&id===null))throw Error('NAVIGATION_TARGET_INVALID');
  if(this.choosing)throw Error('NATIVE_PICKER_BUSY');this.choosing=true;
  const frame=e.senderFrame,old=this.selection;
  const target=(reg:ProjectRegistry)=>{
   if(draft){const projectId=noProject(id as string|null);if(projectId&&!reg.projects.some(p=>p.id===projectId))throw Error('PROJECT_UNKNOWN');return{conversationId:null,projectId};}
   const c=reg.conversations.find(c=>c.id===id);if(!c)throw Error('CONVERSATION_UNKNOWN');
   return{conversationId:c.id,projectId:c.projectId};
  };
  try{
   target(await this.load()); // Reject an unknown target before disturbing the current owner.
   return await this.changeSelection(e,old,frame,target);
  }finally{this.disclosureTransition=false;this.transition=false;this.choosing=false;this.native.resume();}
 }
 async pick(e:AuthorityEvent,draft=false):Promise<ConversationSelection|null>{
  this.sender(e);if(this.choosing)throw Error('NATIVE_PICKER_BUSY');this.choosing=true;
  const frame=e.senderFrame,old=this.selection;
  try{
   // CHOICE_PENDING keeps the current owner usable while the native menu is open.
   const reg=await this.load();const options:NativeAuthorityOption[]=[];
   if(draft){
    options.push({key:'new:',label:'New chat — no project'});
    for(const p of reg.projects)options.push({key:'new:'+p.id,label:p.label.slice(0,100)+' · '+p.id,group:p.archivedAt?'Archived projects':'Projects'});
   }else{
    for(const c of reg.conversations){const p=reg.projects.find(p=>p.id===c.projectId);options.push({key:'chat:'+c.id,label:(c.title||'Untitled chat').slice(0,100)+' · '+c.id,group:(c.archived?'Archived · ':'')+(p?.label??'No project')});}
   }
   const chosen=await this.native.choose(options);this.sender(e);
   if(e.sender.mainFrame!==frame||this.selection!==old)throw Error('CONVERSATION_EPOCH_STALE');
   if(chosen===null)return null;
   if(!options.some(x=>x.key===chosen))throw Error('NATIVE_SELECTION_INVALID');
   return await this.changeSelection(e,old,frame,latest=>{
    if(draft){const p=chosen.slice(4);if(p&&!latest.projects.some(x=>x.id===p))throw Error('PROJECT_UNKNOWN');return{conversationId:null,projectId:p||null};}
    const c=latest.conversations.find(c=>'chat:'+c.id===chosen);if(!c)throw Error('CONVERSATION_UNKNOWN');
    return{conversationId:c.id,projectId:c.projectId};
   });
  }finally{this.disclosureTransition=false;this.transition=false;this.choosing=false;this.native.resume();}
 }
 /** Short read/modify/write operations drain before a selection commits; long tasks do not block navigation. */
 operation(){if(this.transition)throw Error('NATIVE_SELECTION_IN_PROGRESS');let done!:()=>void;const p=new Promise<void>(r=>{done=r;});this.operations.add(p);return()=>{this.operations.delete(p);done();};}
 /** A draft must match the project selected by MAIN; it carries no existing conversation material. */
 draft(e:AuthorityEvent,projectId:unknown){
  this.sender(e);const p=noProject(typeof projectId==='string'?projectId:null);
  // MAIN selection originates in authenticated navigation or an explicit native choice.
  const s=this.current(e);if(s.conversationId!==null||s.projectId!==p)throw Error('NATIVE_DRAFT_SELECTION_REQUIRED');return s;
 }
 created(e:AuthorityEvent,s:Selection,c:ConversationEntry){this.fence(s);if(s.conversationId!==null||noProject(c.projectId)!==s.projectId)throw Error('NATIVE_DRAFT_SELECTION_REQUIRED');const value=this.commit(e,c.id,c.projectId);this.adoption={selection:this.current(e),origin:s,projectId:s.projectId};return value;}
 async adoptDraft<T>(e:AuthorityEvent,id:unknown,work:()=>Promise<T>):Promise<T>{
  const s=this.assert(e,id);if(this.adoption?.selection!==s||this.adopting)throw Error('DRAFT_ADOPTION_NOT_AUTHORIZED');
  this.adopting=true;try{return await work();}finally{this.adopting=false;this.adoption=undefined;}
 }
 draftAttachment(e:AuthorityEvent,project:unknown){if(this.adopting&&this.adoption){const s=this.current(e);if(s===this.adoption.selection&&noProject(typeof project==='string'?project:null)===this.adoption.projectId)return this.adoption.origin;}return this.draft(e,project);}
 taskControl(e:AuthorityEvent,owner:unknown,session:unknown){this.sender(e);const run=[...this.runs.values()].find(r=>!r.settled&&r.expiresAt>this.now()&&r.selection.sender===e.sender&&r.selection.frame===e.senderFrame&&r.sessionId===session&&(owner===undefined||r.selection.conversationId===owner));if(!run)throw Error('TASK_CONTROL_NOT_AUTHORIZED');return run;}
 async attachmentChoice(e:AuthorityEvent){const s=this.current(e),live=this.disclosureGuard();live();const result=await this.native.choose([{key:'local',label:'Attach local files'},{key:'cross',label:'Review selected files from another conversation'},{key:'revoke',label:'Revoke cross-conversation file access'}]);this.fence(s);live();if(result==='revoke')this.invalidateDisclosures();return result;}
 projectCreated(e:AuthorityEvent,projectId:string){return this.commit(e,null,projectId);}
 async content(e:AuthorityEvent,id:unknown){
  const s=this.assert(e,id),reg=await this.load();this.fence(s);
  const c=reg.conversations.find(c=>c.id===id);if(!c)throw Error('CONVERSATION_UNKNOWN');
  return{selection:this.snapshot(e)!,conversation:c,draft:reg.drafts[c.id]??'',draftRevision:reg.draftRevisions?.[c.id]??0};
 }
 write(e:AuthorityEvent,id:unknown,proof:unknown){
  const p=proof as {epoch?:unknown;revision?:unknown}|undefined,s=this.assert(e,id,p?.epoch);
  if(!p||p.epoch!==s.epoch||!Number.isSafeInteger(p.revision)||(p.revision as number)<=this.revision)throw Error('CONVERSATION_WRITE_STALE');
  this.revision=p.revision as number;return s;
 }
 async confirmSearch(e:AuthorityEvent,query:string){
  this.sender(e);const old=this.selection,frame=e.senderFrame;
  const yes=await this.native.confirm('Search saved conversation text?',`Exact query: ${query}\nSearch saved text locally, including archived conversations. Return matching titles only; no transcript or model dispatch. Opening a result navigates to that conversation; it does not authorize sharing its contents.`);
  this.sender(e);if(this.selection!==old||e.sender.mainFrame!==frame)throw Error('CONVERSATION_EPOCH_STALE');
  return yes;
 }
 async chooseMaterials(e:AuthorityEvent,options:readonly NativeAuthorityOption[]){const s=this.current(e),live=this.disclosureGuard();live();const result=await this.native.chooseMany(options);this.fence(s);live();return result;}
 confirm(e:AuthorityEvent,message:string,detail:string):Promise<boolean>;
 confirm(e:AuthorityEvent,message:string,detail:string,opts:{task:boolean}):Promise<boolean|'stop'>;
 async confirm(e:AuthorityEvent,message:string,detail:string,opts?:{task:boolean}){
  const s=this.current(e),live=this.disclosureGuard();live();
  const task=opts?.task===true&&!!this.native.confirmTask;
  const result=task?await this.native.confirmTask!(message,detail):await this.native.confirm(message,detail);
  this.fence(s);live();return task&&result==='stop'?'stop':result===true;
 }
 canStopTask(e:AuthorityEvent,id:string){const r=this.runs.get(id),s=this.current(e);return!!r&&!r.settled&&!r.stopped&&r.dispatchPhase!=='dispatch-started'&&r.selection===s&&r.selection.sender===e.sender&&r.selection.frame===e.senderFrame&&!r.sessionId.startsWith('local:')&&r.expiresAt>this.now();}
 requestTaskStop(e:AuthorityEvent,id:string){const r=this.runOwner(e,id);if(r.settled)throw Error('TASK_CONTROL_NOT_AUTHORIZED');if(!r.stopped){r.stopped=true;r.saved=false;this.invalidateDisclosures();}return r;}
 runWrite(e:AuthorityEvent,id:unknown){const r=this.runOwner(e,id);let done!:()=>void;const pending=new Promise<void>(resolve=>{done=resolve;});r.writes.add(pending);return()=>{r.writes.delete(pending);done();if(r.settled&&r.saved&&!r.writes.size&&this.runs.get(r.id)===r)this.runs.delete(r.id);};}
 async drainRunWrites(run:Run){let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([Promise.all([...run.writes]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('TASK_STOP_PERSISTENCE_TIMEOUT')),5000);})]);}finally{if(timer)clearTimeout(timer);}}
 /** These lifecycle facts originate only in MAIN's owned invocation/transport fence. */
 enterRun(run:Run){if(this.runs.get(run.id)!==run||run.settled||run.stopped)throw Error('TASK_CONTROL_NOT_AUTHORIZED');run.dispatchPhase='listener-entered';}
 dispatchRun(e:AuthorityEvent,run:Run){if(this.runOwner(e,run.id)!==run||run.settled||run.stopped)throw Error('TASK_CONTROL_NOT_AUTHORIZED');this.fence(run.selection);run.dispatchPhase='dispatch-started';}
 finishRun(run:Run){if(this.runs.get(run.id)===run)run.invocationFinished=true;}
 stoppedRunContained(run:Run){return this.runs.get(run.id)===run&&run.stopped&&run.invocationFinished&&run.dispatchPhase!=='dispatch-started'&&(run.cancellation==='confirmed'||run.cancellation==='rejected');}
 persistenceFailed(run:Run){if(this.runs.get(run.id)===run)run.persistenceFailures++;}
 private pruneSettled(){for(const[id,run]of this.runs)if(run.settled&&!run.writes.size&&run.expiresAt<=this.now())this.runs.delete(id);}
 admit(e:AuthorityEvent,id:string,sessionId:string,runId:string){
  const s=this.assert(e,id);if(!/^[a-f0-9-]{36}$/i.test(runId))throw Error('TASK_ID_REPLAY');
  this.pruneSettled();
  const busy=[...this.runs.values()].find(r=>!r.settled&&r.sessionId===sessionId);
  if(busy)throw Error(busy.dispatchPhase==='dispatch-started'&&busy.stopped?'TASK_SESSION_BUSY: TASK_STOP_RUNTIME_UNCONFIRMED; the local stop callback is not proof that the original runtime work ended.':busy.cancellation==='rejected'?'TASK_SESSION_BUSY: TASK_STOP_CANCEL_REJECTED; waiting for proof that the original task and its persistence are contained.':busy.cancellation==='pending'?'TASK_SESSION_BUSY: TASK_STOP_CANCEL_PENDING; waiting for the original callback and persistence to settle.':'TASK_SESSION_BUSY');
  let identityReceipt:RunIdentityReceipt;try{identityReceipt=(this.identityStore??getDefaultRunIdentityStore()).reserve(runId);}catch(error){if((error as {code?:string})?.code==='RUN_ID_REPLAY')throw Error('TASK_ID_REPLAY');throw error;}
  const run:Run={selection:s,id:runId,sessionId,revision:0,expiresAt:this.now()+LIFE,settled:false,stopped:false,dispatchPhase:'not-entered',invocationFinished:false,persistenceFailures:0,identityReceipt,writes:new Set()};this.runs.set(runId,run);return run;
 }
 consumeRun(run:Run,stoppedWrite=false){if(this.runs.get(run.id)===run){if(run.stopped&&!stoppedWrite)return;run.saved=true;if(run.settled&&!run.writes.size)this.runs.delete(run.id);}}
 settle(run:Run){if(this.runs.get(run.id)===run){
  if(run.stopped&&!this.stoppedRunContained(run))return;
  // Include terminal persistence begun after the first Stop drain snapshot.
  if(run.writes.size){if(!run.settlingWrites){run.settlingWrites=true;void Promise.all([...run.writes]).then(()=>{run.settlingWrites=false;this.settle(run);});}return;}
  run.settled=true;revokeRunIdentityReceipt(run.identityReceipt);run.expiresAt=this.now()+300000;if(run.saved)this.runs.delete(run.id);this.pruneSettled();
 }}
 runOwner(e:AuthorityEvent,runId:unknown){
  this.sender(e);const r=typeof runId==='string'?this.runs.get(runId):undefined;
  if(!r||r.selection.sender!==e.sender||r.selection.frame!==e.senderFrame||r.expiresAt<=this.now())throw Error('TASK_WRITE_NOT_AUTHORIZED');
  return r;
 }
 /** A MAIN-admitted run can append/finalize only its own two messages, never rewrite history. */
 async runPatch(e:AuthorityEvent,runId:unknown,messages:unknown,revision:unknown){
  const r=this.runOwner(e,runId);
  if(!Number.isSafeInteger(revision)||(revision as number)<=r.revision||!Array.isArray(messages)||messages.length>2)throw Error('TASK_WRITE_STALE');
  const uid='t'+r.id,aid=uid+'-a';
  if(messages.some((m:any)=>!m||!([uid,aid].includes(m.id))||typeof m.text!=='string'||m.text.length>24000||(m.id===uid?m.role!=='user':m.role!=='assistant'))||new Set(messages.map((m:any)=>m.id)).size!==messages.length)throw Error('TASK_MESSAGE_SCOPE');
  const reg=await this.load();this.runOwner(e,runId);
  const c=reg.conversations.find(c=>c.id===r.selection.conversationId);if(!c)throw Error('CONVERSATION_UNKNOWN');
  const rows=messages as ChatMessage[],ids=new Set(rows.map(m=>m.id));
  if(r.stopped&&rows.some(m=>m.id===aid&&m.state!=='stopped'))throw Error('TASK_STOPPED_WRITE');
  r.revision=revision as number;
  const next=[...c.messages.filter(m=>!ids.has(m.id)),...rows];
  // The untouched prefix is not caller-supplied. Provenance never grants B writes.
  return{conversationId:c.id,messages:next,baseDigest:digest(c.messages),run:r};
 }
}
