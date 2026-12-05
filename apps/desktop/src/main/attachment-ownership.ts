import {randomUUID} from 'node:crypto';
import {LOCAL_PROJECTLESS_PROJECT_ID,PROJECTLESS_PROJECT_ID,type ProjectRegistry} from '@muse-code-desktop/domain/projects';
import type {AttachmentStore} from './attachments.js';
export type AttachmentView={token:string;ownerId:string;generation:number;kind:'conversation'|'draft';projectId:string|null};
type Entry=AttachmentView&{sender:any;frame:any;staged:Set<string>;authority:unknown};
/** Checked main-app ingress, not work telemetry. Production roots this scope in native conversation authority; tokens alone only provide freshness. */
export class AttachmentScopes {
 private contexts=new Map<number,Entry>();private drafts=new Map<number,Entry>();private versions=new Map<number,number>();private pending=new Map<number,symbol>();
 constructor(private registry:()=>Promise<ProjectRegistry>,private trusted:(event:any)=>boolean,private revoke?:(sender:number)=>void,private authority?:(e:any,kind:string,id:unknown,project:unknown)=>unknown){}
 private sender(e:any){if(!e.senderFrame||!e.sender?.id||!this.trusted(e))throw Error('IPC_SENDER');return e.sender.id as number;}
 /** Renderer counters are compatibility hints, never a MAIN watermark or authority. */
 async open(e:any,kind:unknown,id:unknown,projectId:unknown,_generation?:unknown):Promise<AttachmentView|null>{
  const sender=this.sender(e);
  if(kind!=='closed'&&kind!=='conversation'&&kind!=='draft')throw Error('ATTACH_SCOPE');
  if(kind==='closed'){
   const previous=this.contexts.get(sender);if(previous?.kind==='draft')this.drafts.set(sender,previous);
   this.pending.delete(sender);this.contexts.delete(sender);this.revoke?.(sender);return null;
  }
  const proof=this.authority?.(e,kind,id,projectId),ticket=Symbol();
  this.pending.set(sender,ticket);
  try{
   const reg=await this.registry();
   const check=()=>{this.sender(e);if(this.pending.get(sender)!==ticket||this.authority?.(e,kind,id,projectId)!==proof)throw Error('ATTACH_SCOPE_STALE');};
   check();let ownerId:string,project:string|null=null,retained:Entry|undefined;
   if(kind==='conversation'){
    const c=reg.conversations.find(c=>c.id===id);if(!c)throw Error('ATTACH_OWNER');
    const p=reg.projects.find(p=>p.id===c.projectId),localProjectless=c.projectId===LOCAL_PROJECTLESS_PROJECT_ID&&c.localBackend?.kind==='muxboost-local'&&c.localBackend.threadId===c.id&&!c.provider&&!c.hostSessionId;if(c.projectId!==PROJECTLESS_PROJECT_ID&&!localProjectless&&!p)throw Error('ATTACH_OWNER');ownerId=c.id;project=p?.id??null;
   }else{
    if(projectId!==null&&projectId!==undefined){if(typeof projectId!=='string'||!reg.projects.some(p=>p.id===projectId))throw Error('ATTACH_OWNER');project=projectId;}
    retained=this.drafts.get(sender);
    if(id!==null&&id!==undefined){if(!retained||retained.ownerId!==id||retained.sender!==e.sender||retained.frame!==e.senderFrame||retained.projectId!==project)throw Error('ATTACH_OWNER');ownerId=retained.ownerId;}
    else if(retained&&retained.authority===proof&&retained.projectId===project)ownerId=retained.ownerId;
    else{ownerId='draft-'+randomUUID();retained=undefined;}
   }
   check();const previous=this.contexts.get(sender);
   if(previous&&previous.authority===proof&&previous.ownerId===ownerId&&previous.kind===kind&&previous.frame===e.senderFrame)return this.public(previous);
   const generation=(this.versions.get(sender)??0)+1;
   const c:Entry={token:randomUUID(),ownerId,generation,kind,projectId:project,sender:e.sender,frame:e.senderFrame,staged:retained?.staged??new Set(),authority:proof};
   // Publish only after all validation; failed attempts leave the previous entry and watchers intact.
   if(previous?.kind==='draft')this.drafts.set(sender,previous);
   this.versions.set(sender,generation);this.contexts.set(sender,c);if(kind==='draft')this.drafts.set(sender,c);this.revoke?.(sender);return this.public(c);
  }finally{if(this.pending.get(sender)===ticket)this.pending.delete(sender);}
 }
 private public(c:Entry):AttachmentView{return{token:c.token,ownerId:c.ownerId,generation:c.generation,kind:c.kind,projectId:c.projectId};}
 async capture(e:any,token:unknown,owner?:unknown){const sender=this.sender(e),c=this.contexts.get(sender);if(!c||typeof token!=='string'||c.token!==token||c.sender!==e.sender||c.frame!==e.senderFrame||(owner!==undefined&&owner!==c.ownerId))throw Error('ATTACH_OWNER');const reg=await this.registry();this.current(c);if(c.kind==='conversation'&&!reg.conversations.some(x=>x.id===c.ownerId))throw Error('ATTACH_OWNER');return{context:c,registry:reg};}
 current(c:Entry){const proof=this.authority?.({sender:c.sender,senderFrame:c.frame},c.kind,c.ownerId,c.projectId);if(proof!==c.authority||this.contexts.get(c.sender.id)!==c||c.sender.isDestroyed?.())throw Error('ATTACH_SCOPE_STALE');}
 async authorize(e:any,token:unknown,id:unknown,store:AttachmentStore,owner?:unknown){const s=await this.capture(e,token,owner);if(typeof id!=='string'||!id||id.length>256)throw Error('ATTACH_OWNER');let d;try{d=store.describe(id);}catch{throw Error('ATTACH_OWNER');}if(d.ownerId!==s.context.ownerId)throw Error('ATTACH_OWNER');const c=s.registry.conversations.find(c=>c.id===s.context.ownerId);if(!s.context.staged.has(id)&&!(s.context.kind==='conversation'&&(c?.attachments.includes(id)||(d.sentTurnIds?.length??0)>0)))throw Error('ATTACH_OWNER');return{...s,descriptor:d};}
 staged(c:Entry,id:string){this.current(c);if(c.staged.size>=32)throw Error('ATTACH_DRAFT_LIMIT');c.staged.add(id);}
 stagedIds(){return new Set([...this.contexts.values(),...this.drafts.values()].flatMap(c=>[...c.staged]));}
 async cleanupContext(){const reg=await this.registry();return{knownOwners:new Set(reg.conversations.map(c=>c.id)),referenced:new Set(reg.conversations.flatMap(c=>[...c.attachments])),staged:this.stagedIds()};}
 visibleOwner(sender?:number){return(sender===undefined?[...this.contexts.values()].find(c=>c.kind==='conversation'):this.contexts.get(sender))?.ownerId??null;}
 closeSender(sender:number){this.contexts.delete(sender);this.pending.delete(sender);this.versions.delete(sender);this.revoke?.(sender);this.drafts.delete(sender);}
}
export function validateAttachmentPatch(owner: string, previous: readonly string[], next: readonly string[], store: AttachmentStore): void {
 // A strict removal can retain another missing sidecar. These references confer
 // no read rights; every stat, preview and dispatch still checks the stored owner.
 const retained = new Set(next);
 const surviving = previous.filter(id => retained.has(id));
 if (next.length < previous.length && surviving.length === next.length && surviving.every((id, i) => id === next[i])) return;
 for (const id of next) {
   try { if (store.describe(id).ownerId !== owner) throw Error(); }
   catch { throw Error('ATTACH_OWNER'); }
 }
}
export function registerOwnedAttachmentIpc(ipc:{handle:(name:string,fn:(event:any,...args:any[])=>unknown)=>unknown},store:()=>AttachmentStore,scopes:AttachmentScopes):void{
 ipc.handle('attach:stat',async(e,id,token)=>{const s=await scopes.authorize(e,token,id,store());scopes.current(s.context);return store().stat(id);});
 ipc.handle('attach:readText',async(e,id,token)=>{const s=await scopes.authorize(e,token,id,store());if(s.descriptor.status&&s.descriptor.status!=='ready')throw Error('ATTACH_UNREADABLE');const text=await store().modelText(id);const latest=await scopes.authorize(e,token,id,store());if(latest.descriptor.sha256!==s.descriptor.sha256)throw Error('ATTACH_CHANGED');return text;});
 ipc.handle('attach:remove',async(e,id,token)=>{const s=await scopes.authorize(e,token,id,store());if(s.descriptor.sentTurnIds?.length)throw Error('ATTACH_IN_USE');scopes.current(s.context);store().remove(id);s.context.staged.delete(id);});
}
