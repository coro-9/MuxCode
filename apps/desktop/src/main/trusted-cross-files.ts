import {randomUUID,createHash} from 'node:crypto';
import {RetainedDisclosure,disclosureHash} from './retained-disclosure.js';
import {destinationFingerprint,sameCrossDestination,type CrossDestination} from './disclosure-destination.js';
export {sameCrossDestination,type CrossDestination} from './disclosure-destination.js';
import type {ProjectRegistry} from '@muse-code-desktop/domain/projects';
import type {AttachmentDescriptor,ProviderSessionBinding} from '@muse-code-desktop/shared-contracts';
import type {AttachmentStore} from './attachments.js';
import {TrustedConversationAuthority,TASK_STOP_REQUESTED,type AuthorityEvent} from './trusted-conversation-authority.js';

export interface CrossFileDispatch {readonly destination?:CrossDestination;readonly materials?:readonly string[];readonly includedMaterials?:(payload:unknown)=>readonly string[];readonly text:string;readonly beforeDispatch:()=>Promise<void>;readonly check?:()=>Promise<void>;readonly finish:(outcome?:'completed'|'failed')=>void}
const fingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
type Material={owner:string;descriptor:AttachmentDescriptor;fingerprint:string};
type Grant={id:string;selection:ReturnType<TrustedConversationAuthority['current']>;binding:CrossDestination;bindingHash:string;files:Material[];expires:number;runId?:string;shared:boolean;used:boolean;releases:(()=>void)[]};
/** B bytes never leave MAIN through this API. Read authority and disclosure are distinct native decisions. */
export class TrustedCrossFiles {
 private grant?:Grant;
 private audit:Readonly<Record<string,unknown>>[]=[];
 /** MAIN-only bounded receipts, no IPC export or raw identities/content. */
 auditSnapshot(){return this.audit.map(row=>({...row}));}
 private record(action:string,g:Grant,outcome:string){
  this.audit.push({at:new Date(this.now()).toISOString(),action,outcome,grantHash:fingerprint(g.id),
   ownerScopeHash:fingerprint([g.selection.conversationId,g.selection.projectId,g.selection.epoch]),
   materialScopeHashes:g.files.map(f=>fingerprint([f.owner,f.descriptor.id,f.descriptor.sha256,f.descriptor.byteCount])),
   destinationHash:g.bindingHash,runHash:g.runId?fingerprint(g.runId):null,
   decisionOrigin:'main-native-callback',allowedAction:'read-selected-files-once'});
  if(this.audit.length>100)this.audit.splice(0,this.audit.length-100);
 }
 private busy=false;
 private generation=0;
 private expiry?:ReturnType<typeof setTimeout>;
 constructor(private authority:TrustedConversationAuthority,private load:()=>Promise<ProjectRegistry>,
  private store:()=>AttachmentStore,private binding:(owner:string,session:string)=>CrossDestination|Promise<CrossDestination>,
  private now=()=>Date.now(),readonly retained=new RetainedDisclosure()){authority.onRevoke(()=>this.revoke());}
 revoke(){this.generation++;clearTimeout(this.expiry);this.expiry=undefined;const g=this.grant;this.grant=undefined;if(g){this.record('revoke',g,'authority-ended');for(const release of g.releases)release();}}
 has(){return!!this.grant;}
 private async check(g:Grant){
  if(this.grant!==g||g.expires<=this.now())throw Error('CROSS_FILE_GRANT_EXPIRED');
  this.authority.fence(g.selection);
  if(destinationFingerprint(await this.binding(g.selection.conversationId!,g.binding.sessionId))!==g.bindingHash)throw Error('CROSS_FILE_DESTINATION_CHANGED');
  const reg=await this.load();this.authority.fence(g.selection);
  if(this.grant!==g||g.expires<=this.now())throw Error('CROSS_FILE_GRANT_EXPIRED');
  for(const f of g.files){
   const c=reg.conversations.find(c=>c.id===f.owner),d=this.store().describe(f.descriptor.id);
   if(!c?.attachments.includes(d.id)||d.ownerId!==f.owner||fingerprint(d)!==f.fingerprint)throw Error('CROSS_FILE_PROVENANCE_CHANGED');
   this.store().readVerified(d.id,f.owner,5*1024*1024);
  }
 }
 async select(e:AuthorityEvent,sessionId:string){
  if(this.busy)throw Error('NATIVE_PICKER_BUSY');this.busy=true;this.revoke();const generation=this.generation;
  const live=()=>{if(generation!==this.generation)throw Error('CROSS_FILE_SELECTION_REVOKED');};
  try{
   const selection=this.authority.current(e);if(!selection.conversationId)throw Error('CONVERSATION_REQUIRED');
   const binding=await this.binding(selection.conversationId,sessionId),reg=await this.load();this.authority.fence(selection);
   const materials:Material[]=[];
   for(const c of reg.conversations){if(c.id===selection.conversationId)continue;
    for(const id of c.attachments){try{const d=this.store().describe(id);
     if(d.ownerId!==c.id||d.warning||d.status!=='ready'||!['text','code','document'].includes(d.kind??'')||d.byteCount>5*1024*1024)continue;
     materials.push({owner:c.id,descriptor:d,fingerprint:fingerprint(d)});
    }catch{/* Unreadable, missing or unsafe material is unavailable. */}}
   }
   if(!materials.length)throw Error('CROSS_FILE_NO_ELIGIBLE_MATERIAL');
   const keys=await this.authority.chooseMaterials(e,materials.map(f=>({key:f.descriptor.id,label:f.descriptor.displayName+' ('+f.descriptor.byteCount+' bytes)',group:reg.conversations.find(c=>c.id===f.owner)!.title})));
   this.authority.fence(selection);live();if(!keys?.length)return null;
   if(keys.length>8||new Set(keys).size!==keys.length)throw Error('CROSS_FILE_BATCH_LIMIT');
   const files=keys.map(id=>{const f=materials.find(f=>f.descriptor.id===id);if(!f)throw Error('CROSS_FILE_SELECTION');return f;});
   if(!await this.authority.confirm(e,'Allow one task to read these files locally?',
    files.map(f=>f.descriptor.displayName+' · SHA-256 '+f.descriptor.sha256).join('\n')+'\nRead-only. Nothing is sent to a model by this decision. The next Send asks separately about sharing.'))return null;
   live();this.authority.fence(selection);
   const g:Grant={id:randomUUID(),selection,binding,bindingHash:destinationFingerprint(binding),files,expires:this.now()+300000,shared:false,used:false,releases:[]};
   this.grant=g;this.expiry=setTimeout(()=>{if(this.grant===g)this.revoke();},300000);this.expiry.unref?.();
   try{
    await this.check(g);
    for(const f of files)g.releases.push(this.store().hold([f.descriptor.id],f.owner));
    // Verify local extraction at admission; content stays inside MAIN, never in the renderer result.
    for(const f of files){const text=await this.store().dispatchText(f.descriptor.id);if(Buffer.byteLength(text,'utf8')>128*1024)throw Error('CROSS_FILE_TEXT_LIMIT');}
    await this.check(g);
    this.record('local-read',g,'approved-and-verified');
    return{taskId:g.id,files:files.map(f=>({name:f.descriptor.displayName,sha256:f.descriptor.sha256,bytes:f.descriptor.byteCount})),expiresAt:g.expires,modelShared:false as const};
   }catch(error){this.revoke();throw error;}
  }finally{this.busy=false;}
 }
 async destination(owner:string,session:string){return this.binding(owner,session);}
 async prepare(e:AuthorityEvent,owner:string,session:string,runId:string):Promise<CrossFileDispatch|undefined>{
  const destination=await this.binding(owner,session);
  return this.prepareFor(e,owner,runId,destination,async()=>{if(!sameCrossDestination(await this.binding(owner,session),destination))throw Error('CROSS_FILE_DESTINATION_CHANGED');});
 }
 async prepareFor(e:AuthorityEvent,owner:string,runId:string,destination:CrossDestination,verify:()=>Promise<void>,extraDetail=''):Promise<CrossFileDispatch|undefined>{
  const g=this.grant;if(!g)return undefined;
  const session=destination.sessionId;
  if(g.runId)throw Error('CROSS_FILE_TASK_MISMATCH');
  try{
   this.authority.assert(e,owner,g.selection.epoch);
   g.runId=runId;await this.check(g);await verify();
   const decision=await this.authority.confirm(e,'Share selected files with this model for ONE task?',
    'Provider: '+destination.providerId+'\nConnection: '+(destination.connectionId??'local')+'\nAccount: '+(destination.accountId??'local device')+'\nModel: '+destination.modelId+'\nSession: '+session+'\nRun: '+runId+'\n'+g.files.map(f=>f.descriptor.displayName+' · '+f.descriptor.sha256).join('\n')+
    '\n'+extraDetail+'\nThe selected file text will be sent to this destination. Previously shared context may remain in saved answers or the recipient session. This may consume provider usage. Cancel sends nothing.',{task:this.authority.canStopTask(e,runId)});
   if(decision==='stop')throw TASK_STOP_REQUESTED;
   if(!decision)throw Error('CROSS_FILE_SHARE_CANCELLED');
   await this.check(g);g.shared=true;this.record('model-sharing',g,'approved');
   const chunks:string[]=[];
   for(const f of g.files){const text=await this.store().dispatchText(f.descriptor.id);await this.check(g);chunks.push('[Read-only selected file: '+f.descriptor.displayName+'; SHA-256 '+f.descriptor.sha256+']\n'+text);}
   const text=chunks.join('\n\n');if(Buffer.byteLength(text,'utf8')>128*1024)throw Error('CROSS_FILE_TEXT_LIMIT');
   const check=async()=>{await this.check(g);await verify();if(!g.shared||g.runId!==runId)throw Error('CROSS_FILE_SHARE_REPLAY');};
   return{destination,materials:g.files.map(f=>disclosureHash([f.owner,f.descriptor.id,f.descriptor.sha256])),includedMaterials:payload=>{const strings:string[]=[];const walk=(v:unknown,depth=0)=>{if(depth>12||strings.length>=256)return;if(typeof v==='string')strings.push(v);else if(Array.isArray(v))for(const x of v)walk(x,depth+1);else if(v&&typeof v==='object')for(const x of Object.values(v))walk(x,depth+1);};walk(payload);return g.files.filter((_f,i)=>strings.some(s=>s.includes(chunks[i]))).map(f=>disclosureHash([f.owner,f.descriptor.id,f.descriptor.sha256]));},text,check,beforeDispatch:async()=>{await check();if(g.used)throw Error('CROSS_FILE_SHARE_REPLAY');g.used=true;
    await check();this.record('adapter-admission',g,'authorized-not-delivery');},finish:outcome=>{this.record('task-finished',g,outcome??'unknown');if(this.grant===g)this.revoke();}};
  }catch(error){this.record('model-sharing',g,'denied-or-invalidated');this.revoke();throw error;}
 }
}
