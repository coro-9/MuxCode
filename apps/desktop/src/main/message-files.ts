import {createHash} from 'node:crypto';
import {lstat,open,realpath} from 'node:fs/promises';
import {basename,isAbsolute,relative,resolve} from 'node:path';
import * as yauzl from 'yauzl';
import {updateConversation,type ProjectRegistry} from '@muse-code-desktop/domain/projects';
import type {AttachmentDescriptor,MessageAttachmentReceipt,ToolActivity} from '@muse-code-desktop/shared-contracts';
import {AttachmentStore,credentialWarning,type MessageFileLink} from './attachments.js';
import {inside,owned} from './muxboost/owned-paths.js';
import {ecoFileReceipt} from './providers/eco-file-receipt.js';
import {isLocalConversation} from '../muxboost/chat-backend.js';
import type {LocalThread,LocalMessage,LocalOriginalReceipt} from '../muxboost/contracts.js';
import {checkTurnBudget} from './turn-input.js';

export const MESSAGE_FILE_LIMITS={bytes:8*1024*1024,outputs:16,entries:256,expanded:32*1024*1024,ratio:100} as const;
export type OutputStamp={size:number;mtime:number;ino:number;dev:number};
export function outputEligible(p:string){return p.length<=512&&!isAbsolute(p)&&!/[\x00-\x1f:]/.test(p)&&p.split('/').length<=6&&!p.split('/').some(s=>!s||s==='..'||s.startsWith('.')||/^(node_modules|vendor|dist.*|build|target|coverage|temp|tmp|venv)$/i.test(s)||credentialWarning(s)!==null||/judge/i.test(s));}
/** No watch, scan or execution. Called only for explicit normalized tool receipts. */
export async function outputStamp(root:string,p:string):Promise<OutputStamp|null>{
 if(!outputEligible(p))throw Error('FILE_OUTPUT_PATH');const target=await owned(root,resolve(root,p));
 try{const s=await lstat(target);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>MESSAGE_FILE_LIMITS.bytes||await realpath(target)!==target)throw Error('FILE_OUTPUT_LINK_OR_LIMIT');return{size:s.size,mtime:s.mtimeMs,ino:s.ino,dev:s.dev};}
 catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}
}
async function outputBytes(root:string,p:string,check:()=>void){
 check();const before=await outputStamp(root,p);check();if(!before)throw Error('FILE_UNAVAILABLE');const target=resolve(root,p),f=await open(target,'r');
 try{check();const st=await f.stat();check();if(st.ino!==before.ino||st.dev!==before.dev||st.nlink!==1||st.size!==before.size)throw Error('FILE_CHANGED');const bytes=await f.readFile();check();const after=await outputStamp(root,p);check();const end=await f.stat();check();if(bytes.length!==before.size||JSON.stringify(before)!==JSON.stringify(after)||end.mtimeMs!==before.mtime||end.size!==before.size)throw Error('FILE_CHANGED');return{bytes,target};}finally{await f.close();}
}
export function zipListing(bytes:Uint8Array):Promise<readonly {name:string;bytes:number}[]>{return new Promise((ok,no)=>{
 const rows:{name:string;bytes:number}[]=[];let total=0,closed=false;let archive:yauzl.ZipFile|undefined;
 const finish=(error?:unknown)=>{if(closed)return;closed=true;clearTimeout(timer);archive?.close();error?no(error):ok(rows);};
 const timer=setTimeout(()=>finish(Error('ZIP_LIST_LIMIT')),1500);timer.unref?.();
 yauzl.fromBuffer(Buffer.from(bytes),{lazyEntries:true,decodeStrings:true,validateEntrySizes:true},(error,z)=>{
  if(error||!z){finish(Error('ZIP_UNAVAILABLE'));return;}if(closed){z.close();return;}archive=z;z.on('error',()=>finish(Error('ZIP_UNAVAILABLE')));z.on('end',()=>finish());z.on('entry',(e:yauzl.Entry)=>{
   const name=e.fileName,parts=name.replace(/\/$/,'').split('/');total+=e.uncompressedSize;
   if(rows.length>=MESSAGE_FILE_LIMITS.entries||name.length>512||/[\\\x00-\x1f:]/.test(name)||name.startsWith('/')||parts.length>8||parts.some(p=>!p||p==='..'||p==='.')||(e.generalPurposeBitFlag&1)!==0||((e.externalFileAttributes>>>16)&0o170000)===0o120000||total>MESSAGE_FILE_LIMITS.expanded||e.uncompressedSize/Math.max(1,e.compressedSize)>MESSAGE_FILE_LIMITS.ratio){finish(Error('ZIP_UNSAFE_OR_LIMITED'));return;}
   rows.push({name,bytes:e.uncompressedSize});z.readEntry();
  });z.readEntry();
 });
});}
type Dependencies={load:()=>Promise<ProjectRegistry>;save:(r:ProjectRegistry)=>Promise<void>;store:AttachmentStore;commit:<T>(work:()=>Promise<T>)=>Promise<T>};
export class MessageFiles {
 constructor(private readonly deps:Dependencies){}
 private localThreads?: (projectId:string|null,id:string)=>Promise<LocalThread>;
 /** MAIN wiring only. LocalChats remains the sole local transcript authority. */
 bindLocalThreads(load:(projectId:string|null,id:string)=>Promise<LocalThread>){this.localThreads=load;}
 releaseLocalPending(thread:LocalThread,check:()=>void){
  const pending=thread.pendingOriginalReservation;if(!pending)return;
  if(thread.submissionHistory?.some(s=>s.messageId===pending.messageId||s.id===pending.submissionId)||thread.messages.some(m=>m.id===pending.messageId||m.originalSubmission?.id===pending.submissionId))throw Error('LOCAL_RESERVATION_UNCERTAIN');
  if(thread.submissionCursor&&pending.submissionId!==thread.submissionCursor.nextId)throw Error('LOCAL_RESERVATION_UNCERTAIN');
  // A stale journal cannot override a newer accepted fence after its message
  // ages out. Validate the entire set before releasing the first reservation.
  for(const id of pending.attachmentIds){check();let links:readonly MessageFileLink[];
   try{links=this.deps.store.messageLinks(id,thread.id);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
   if(!Array.isArray(links))throw Error('LOCAL_RESERVATION_UNCERTAIN');
   for(const link of links){const l=link?.local;if(link?.messageId!==pending.messageId||l?.submissionId!==pending.submissionId)continue;
    const cursor=thread.submissionCursor;
    if(cursor||l.generation!==undefined||l.sequence!==undefined){
     if(!cursor||l.generation!==cursor.generation||l.sequence!==cursor.nextSequence||l.submissionId!==cursor.nextId)throw Error('LOCAL_RESERVATION_UNCERTAIN');
    }
   }
  }
  for(const id of pending.attachmentIds){check();this.deps.store.releaseLocalReservation(id,thread.id,pending.messageId,pending.submissionId);}
 }
 /** Authorized owner recovery only, inside the caller's conversation commit.
  * Registry absence is not deletion proof (its loader can fail closed to an
  * empty registry). Accepted originals of deleted/unknown owners stay retained.
  * LocalChats is reloaded as the sole transcript authority before any mutation. */
 async reconcileLocal(thread:LocalThread,check:()=>void):Promise<{released:number;retained:number}>{
  check();if(!this.localThreads)throw Error('LOCAL_ORIGINAL_STORE_UNAVAILABLE');
  const latest=await this.localThreads(thread.projectId,thread.id);check();
  const reg=await this.deps.load();check();const c=reg.conversations.find(c=>c.id===thread.id);
  if(!c||!isLocalConversation(c)||c.provider||c.hostSessionId||c.localBackend?.threadId!==thread.id||
   (c.projectId==='muxboost-no-project'?null:c.projectId)!==thread.projectId||latest.id!==thread.id||latest.projectId!==thread.projectId||
   (thread.projectId!==null&&!reg.projects.some(p=>p.id===thread.projectId)))throw Error('LOCAL_CONVERSATION_OWNERSHIP');
  const result={released:0,retained:0},refs=new Set(reg.conversations.flatMap(row=>[...row.attachments]));
  const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v),hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/i.test(v);
  const cursor=latest.submissionCursor;
  // LocalChats only ages messages by saving its full 200-message window. An
  // absent accepted message in a shorter transcript could be partial storage.
  const retainedWindowFull=latest.messages.length===200;
  // No async gap in this metadata-only pass. The commit lane and caller's
  // authority check fence registry changes; synchronous exact-link publication
  // cannot race another MAIN sidecar update. No cleanup infers bytes disposable.
  for(const {descriptor:d,links} of this.deps.store.localMessageLinks(thread.id)){
   check();
   for(const link of links){
    const l=link.local;if(!l)continue;
    const pending=latest.pendingOriginalReservation;
    const live=!retainedWindowFull||refs.has(d.id)||links.some(other=>!other.local)||latest.messages.some(m=>m.id===link.messageId||m.originalSubmission?.id===l.submissionId||m.attachmentReceipts?.some(r=>r.id===d.id))||
     !!pending&&(pending.messageId===link.messageId||pending.submissionId===l.submissionId||pending.attachmentIds.includes(d.id));
    const valid=uuid(link.messageId)&&link.runId===link.messageId&&link.direction==='inbound'&&!link.source&&!link.root&&
     uuid(l.submissionId)&&uuid(l.authorityEpoch)&&l.projectId===thread.projectId&&hash(l.requestSha256)&&hash(l.sha256)&&
     l.sha256===d.sha256&&Number.isSafeInteger(l.bytes)&&l.bytes>=0&&l.bytes===d.byteCount&&l.originalName===(d.originalName??d.displayName)&&
     ((l.generation===undefined&&l.sequence===undefined)||(uuid(l.generation)&&Number.isSafeInteger(l.sequence)&&l.sequence!>=1));
    const legacy=latest.submissionHistory?.some(s=>s.id===l.submissionId&&s.messageId===link.messageId&&s.requestSha256===l.requestSha256);
    const sequenced=cursor&&uuid(l.generation)&&l.generation===cursor.generation&&Number.isSafeInteger(l.sequence)&&l.sequence!>=1&&l.sequence!<cursor.nextSequence;
    if(live||!valid||(!legacy&&!sequenced)){result.retained++;continue;}
    check();if(this.deps.store.releaseRetiredLocalLink(d.id,thread.id,link))result.released++;
   }
  }
  return result;
 }
 async prepareLocal(owner:string,projectId:string|null,text:string,ids:readonly string[],check:()=>void){
  const current=async()=>{check();const reg=await this.deps.load();check();const c=reg.conversations.find(c=>c.id===owner);
   if(!c||!isLocalConversation(c)||(c.projectId==='muxboost-no-project'?null:c.projectId)!==projectId||c.localBackend?.threadId!==owner)throw Error('LOCAL_CONVERSATION_OWNERSHIP');
   return c;
  };
  const c=await current();
  // Validate the whole set before reading any payload, including skipped images.
  const descriptors=ids.map(id=>{check();const d=this.deps.store.describe(id);if(d.ownerId!==owner||!c.attachments.includes(id)||d.status!=='ready'||d.delivery==='blocked'||d.warning)throw Error('LOCAL_ORIGINAL_DENIED');return d;});
  const budget=checkTurnBudget(descriptors);if(budget.over)throw Error(budget.over);
  const accepted:AttachmentDescriptor[]=[],parts=[text.trim()];
  for(const d of descriptors){
   if(d.kind==='image')continue;
   if(!['text','code','document'].includes(d.kind??''))throw Error('LOCAL_ORIGINAL_UNSUPPORTED');
   if(!(await current()).attachments.includes(d.id))throw Error('LOCAL_ORIGINAL_REMOVED');
   check();this.deps.store.readVerified(d.id,owner,MESSAGE_FILE_LIMITS.bytes);
   const extracted=await this.deps.store.dispatchText(d.id);
   const latest=await current();check();if(!latest.attachments.includes(d.id))throw Error('LOCAL_ORIGINAL_REMOVED');
   const now=this.deps.store.describe(d.id);
   if(now.ownerId!==owner||now.sha256!==d.sha256||now.byteCount!==d.byteCount)throw Error('LOCAL_ORIGINAL_CHANGED');
   this.deps.store.readVerified(d.id,owner,MESSAGE_FILE_LIMITS.bytes);
   parts.push(`[Attachment: ${d.displayName}]\n${extracted}`);accepted.push(d);
  }
  const input=parts.filter(Boolean).join('\n');
  if(input.length>8000)throw Error('Attachments are too large for MU-1 in one turn. Send less text.');
  if(!input.trim())throw Error('MU-1 reads text attachments only. Skipped originals remain pending.');
  return{input,descriptors:accepted};
 }
 reserveLocal(owner:string,message:LocalMessage,descriptors:readonly AttachmentDescriptor[],check:()=>void):LocalOriginalReceipt[]{
  const s=message.originalSubmission;if(!s||s.owner!==owner||s.messageId!==message.id)throw Error('LOCAL_ORIGINAL_PROVENANCE');
  const runId=message.id;
  return descriptors.map(d=>{check();const now=this.deps.store.describe(d.id);if(now.ownerId!==owner||now.sha256!==d.sha256||now.byteCount!==d.byteCount)throw Error('LOCAL_ORIGINAL_CHANGED');this.deps.store.readVerified(d.id,owner,MESSAGE_FILE_LIMITS.bytes);
   const originalName=d.originalName??d.displayName;
   const link:MessageFileLink={runId,messageId:message.id,direction:'inbound',local:{projectId:s.projectId,submissionId:s.id,authorityEpoch:s.authorityEpoch,requestSha256:s.requestSha256,originalName,sha256:d.sha256,bytes:d.byteCount,...(s.generation!==undefined?{generation:s.generation,sequence:s.sequence}:{})}};
   this.deps.store.linkMessage(d.id,owner,link);
   return{...this.receipt(d,link),id:d.id,runId,direction:'inbound',owner,conversationId:owner,projectId:s.projectId,submissionId:s.id,messageId:message.id,authorityEpoch:s.authorityEpoch,originalName,extraction:'text-extracted'};
  });
 }
 private localBinding(owner:string,message:LocalMessage,r:LocalOriginalReceipt,link:MessageFileLink){
  const s=message.originalSubmission,l=link.local;
  return !!s&&!!l&&s.owner===owner&&s.messageId===message.id&&s.projectId===r.projectId&&s.attachmentIds.includes(r.id)&&
   r.owner===owner&&r.conversationId===owner&&r.messageId===message.id&&r.submissionId===s.id&&r.authorityEpoch===s.authorityEpoch&&r.extraction==='text-extracted'&&
   l.projectId===s.projectId&&l.submissionId===s.id&&l.authorityEpoch===s.authorityEpoch&&l.requestSha256===s.requestSha256&&l.originalName===r.originalName&&l.sha256===r.sha256&&l.bytes===r.bytes&&l.generation===s.generation&&l.sequence===s.sequence;
 }
 verifyLocal(owner:string,message:LocalMessage,check:()=>void){
  for(const r of message.attachmentReceipts??[]){check();const d=this.deps.store.describe(r.id);
   const link=this.deps.store.messageLinks(r.id,owner).find(l=>l.messageId===message.id&&l.runId===r.runId&&l.direction==='inbound');
   if(d.ownerId!==owner||d.sha256!==r.sha256||d.byteCount!==r.bytes||d.displayName!==r.name||(d.originalName??d.displayName)!==r.originalName||!link||!this.localBinding(owner,message,r,link))throw Error('LOCAL_ORIGINAL_PROVENANCE');
   this.deps.store.readVerified(r.id,owner,MESSAGE_FILE_LIMITS.bytes);
  }
 }
 /** User-invoked text export. A saved response is never a workspace-file grant. */
 async responseText(owner:string,messageId:string,check:()=>void){
  check();const reg=await this.deps.load();check();const message=reg.conversations.find(c=>c.id===owner)?.messages.find(m=>m.id===messageId);
  if(!message||message.role!=='assistant'||message.state!=='completed'||!message.text.trim())throw Error('RESPONSE_EXPORT_UNAVAILABLE');
  const bytes=Buffer.from(message.text,'utf8');if(bytes.length>MESSAGE_FILE_LIMITS.bytes)throw Error('RESPONSE_EXPORT_LIMIT');
  return{bytes,sha256:createHash('sha256').update(bytes).digest('hex')};
 }
 private receipt(d:AttachmentDescriptor,link:MessageFileLink):MessageAttachmentReceipt{return{id:d.id,runId:link.runId,direction:link.direction,invocationId:link.invocationId,creationState:link.creationState,name:d.displayName,bytes:d.byteCount,sha256:d.sha256,mediaType:d.mediaType};}
 /** Called after final MAIN dispatch consent, before any transport release. A durable MAIN handoff, not remote acknowledgement. */
 async accept(owner:string,runId:string,text:string,ids:readonly string[],check:()=>void){
  if(ids.length>32||new Set(ids).size!==ids.length)throw Error('FILE_HANDOFF_INPUT');
  return this.deps.commit(async()=>{check();const reg=await this.deps.load();check();const c=reg.conversations.find(c=>c.id===owner);if(!c)throw Error('CONVERSATION_UNKNOWN');const messageId='t'+runId;
   const receipts=ids.map(id=>{const d=this.deps.store.describe(id);if(d.ownerId!==owner||!c.attachments.includes(id)||d.status!=='ready'||d.delivery==='blocked'||d.warning)throw Error('FILE_HANDOFF_DENIED');this.deps.store.readVerified(id,owner,MESSAGE_FILE_LIMITS.bytes);return this.receipt(d,{runId,messageId,direction:'inbound'});});
   if(c.messages.some(m=>m.id===messageId))throw Error('FILE_HANDOFF_REPLAY');
   for(const r of receipts){this.deps.store.linkMessage(r.id!,owner,{runId,messageId,direction:'inbound'});}
   check();await this.deps.save({...updateConversation(reg,owner,{attachments:c.attachments.filter(id=>!ids.includes(id)),messages:[...c.messages,{id:messageId,role:'user',text,state:'sent',at:new Date().toISOString(),attachmentReceipts:receipts}]}),drafts:{...reg.drafts,[owner]:reg.drafts[owner]===text?'':reg.drafts[owner]??''}});
   for(const r of receipts)try{this.deps.store.recordSent(r.id!,runId);}catch{console.warn('MESSAGE_FILE_RETENTION_UNCONFIRMED');}
   // Persistence took ownership even if a Stop/selection change arrived during its await.
   // Return the durable receipt; the final operation fence still prevents transport release.
   return{owner,runId,messageId,ids:[...ids],receipts};
  });
 }
 /** Recoverable retry state for a genuine failed invocation; the durable original message/cards remain truthful. */
 async recover(owner:string,ids:readonly string[],text:string,check:()=>void){return this.deps.commit(async()=>{check();const reg=await this.deps.load(),c=reg.conversations.find(c=>c.id===owner);check();if(c)await this.deps.save({...updateConversation(reg,owner,{attachments:[...new Set([...c.attachments,...ids])]}),drafts:{...reg.drafts,[owner]:reg.drafts[owner]||text}});});}
 async registerOutputs(scope:{conversationId:string;taskId:string;projectPath:string;startedAt?:string},receipt:ToolActivity,baseline:ReadonlyMap<string,OutputStamp>,complete:boolean,check:()=>void){
  if(!['completed','failed','stopped'].includes(receipt.state)||receipt.outcome==='denied'||receipt.diffState==='proposed')return[];
  const root=await realpath(scope.projectPath);await owned(root,root);check();
  const paths=[...new Set([...(receipt.files??[]),...(receipt.changedFiles??[]).filter(f=>f.kind!=='deleted').map(f=>f.path)])].slice(0,MESSAGE_FILE_LIMITS.outputs);
  const outputs:MessageAttachmentReceipt[]=[];
  for(const raw of paths){
   const p=(isAbsolute(raw)?relative(root,raw):raw).replace(/\\/g,'/');if(!outputEligible(p))continue;
   try{const stamp=await outputStamp(root,p);if(!stamp)continue;const before=baseline.get(p),started=scope.startedAt?Date.parse(scope.startedAt):NaN;
    // A bounded text scan can be partial. Only an explicit output/applied-write
    // receipt plus a fresh MAIN task-time stamp can cover an unobserved path.
    // Ordinary read/reference receipts still need a proven baseline change.
    const declared=receipt.filePurpose==='output'||receipt.diffState==='applied'||receipt.changedFiles?.some(f=>f.path===raw&&['added','modified','renamed'].includes(f.kind));
    const fresh=declared&&Number.isFinite(started)&&stamp.mtime>=started&&stamp.mtime<=Date.now()+1000;
    if(before?JSON.stringify(stamp)===JSON.stringify(before):!complete&&!fresh)continue;
    const {bytes,target}=await outputBytes(root,p,check);check();const hash=createHash('sha256').update(bytes).digest('hex');
    const eco=ecoFileReceipt(receipt.title,receipt.output);
    if(eco&&(eco.path!==raw||eco.sha256!==hash))throw Error('FILE_OUTPUT_RECEIPT_CHANGED');
    if(receipt.fileDigests!==undefined){const expected=Array.isArray(receipt.fileDigests)?receipt.fileDigests.filter(d=>d?.path===raw):[];if(expected.length!==1||expected[0]!.sha256!==hash)throw Error('FILE_OUTPUT_RECEIPT_CHANGED');}
    const result=await this.deps.commit(async()=>{check();const reg=await this.deps.load(),c=reg.conversations.find(c=>c.id===scope.conversationId),project=reg.projects.find(p=>p.id===c?.projectId);if(!c||!project||resolve(project.windowsPath)!==root)throw Error('FILE_PROJECT_CHANGED');const messageId='t'+scope.taskId+'-a',current=c.messages.find(m=>m.id===messageId);
     const duplicate=current?.attachmentReceipts?.find(r=>r.runId===scope.taskId&&r.invocationId===receipt.invocationId&&r.sha256===hash&&r.name===basename(target)&&!!r.id&&this.deps.store.messageLinks(r.id,c.id).some(l=>l.source===target&&l.runId===scope.taskId&&l.invocationId===receipt.invocationId));if(duplicate)return duplicate;
     if((current?.attachmentReceipts?.length??0)>=MESSAGE_FILE_LIMITS.outputs)throw Error('FILE_OUTPUT_LIMIT');
     const d=this.deps.store.stageBytes(basename(target),bytes,c.id),link:MessageFileLink={runId:scope.taskId,messageId,direction:'generated',invocationId:receipt.invocationId,creationState:receipt.state==='completed'&&receipt.outcome!=='failed'&&(receipt.exitCode===undefined||receipt.exitCode===0)?'completed':'partial',root,source:target};
     this.deps.store.linkMessage(d.id,c.id,link);this.deps.store.recordSent(d.id,scope.taskId);const out=this.receipt(d,link);
     const row={...current,id:messageId,role:'assistant' as const,text:current?.text??'',state:current?.state??'streaming',at:current?.at??new Date().toISOString(),attachmentReceipts:[...(current?.attachmentReceipts??[]),out]};
     check();await this.deps.save(updateConversation(reg,c.id,{messages:[...c.messages.filter(m=>m.id!==messageId),row]}));check();return out;
    });outputs.push(result);
   }catch{console.warn('MESSAGE_FILE_OUTPUT_REFUSED');}
  }return outputs;
 }
 /** Resolve membership and MAIN-private binding BEFORE any payload/source read. */
 private async resolve(owner:string,messageId:string,id:string,check:()=>void){
  check();const reg=await this.deps.load();check();const c=reg.conversations.find(c=>c.id===owner);
  const local=c&&isLocalConversation(c);
  const thread=local&&this.localThreads?await this.localThreads(c.projectId==='muxboost-no-project'?null:c.projectId,owner):undefined;check();
  const m=local?thread?.messages.find(m=>m.id===messageId):c?.messages.find(m=>m.id===messageId),r=m?.attachmentReceipts?.find(r=>r.id===id);
  if(!c||!m||!r?.runId)throw Error('FILE_NOT_AUTHORIZED');const d=this.deps.store.describe(id);if(d.ownerId!==owner||d.sha256!==r.sha256||d.byteCount!==r.bytes)throw Error('FILE_NOT_AUTHORIZED');
  const link=this.deps.store.messageLinks(id,owner).find(l=>l.messageId===messageId&&l.runId===r.runId&&l.direction===r.direction);if(!link)throw Error('FILE_NOT_AUTHORIZED');
  if(local&&(!this.localBinding(owner,m as LocalMessage,r as LocalOriginalReceipt,link)||d.displayName!==r.name||(d.originalName??d.displayName)!==(r as LocalOriginalReceipt).originalName))throw Error('FILE_NOT_AUTHORIZED');
  if(link.direction==='generated'){const project=reg.projects.find(p=>p.id===c.projectId);if(!project||!link.root||resolve(project.windowsPath)!==link.root||!link.source||!inside(link.root,link.source))throw Error('FILE_NOT_AUTHORIZED');}
  return{d,link};
 }
 private async backing(d:AttachmentDescriptor,link:MessageFileLink,check:()=>void){check();if(!link.source||!link.root)return undefined;const r=await outputBytes(link.root,relative(link.root,link.source).replace(/\\/g,'/'),check);check();if(createHash('sha256').update(r.bytes).digest('hex')!==d.sha256)throw Error('FILE_CHANGED');return r.target;}
 async access(owner:string,messageId:string,id:string,action:'stat'|'preview'|'bytes'|'reveal',page:number,check:()=>void){
  const {d,link}=await this.resolve(owner,messageId,id,check);let original:string|undefined;
  try{original=await this.backing(d,link,check);check();
   const bytes=this.deps.store.readVerified(id,owner,MESSAGE_FILE_LIMITS.bytes);await this.resolve(owner,messageId,id,check);check();
   if(action==='stat')return{descriptor:d,state:'available' as const};
   if(action==='reveal')return{path:original??this.deps.store.retainedPath(id,owner),retained:!original};
   if(action==='bytes')return{bytes,name:d.displayName,sha256:d.sha256,descriptor:d};
   if(d.status&&d.status!=='ready'&&!/\.zip$/i.test(d.originalName??d.displayName))return{descriptor:d,state:'available' as const,unsupported:true,previewReason:'Preview is not available for this format. You can save the original file.'};
   if(d.mediaType==='application/pdf'){const pdf=await this.deps.store.pdf(id,page);await this.resolve(owner,messageId,id,check);await this.backing(d,link,check);check();return{descriptor:d,state:'available' as const,pdf};}
   if(/\.zip$/i.test(d.originalName??d.displayName)){let zip:readonly {name:string;bytes:number}[];try{zip=await zipListing(bytes);}catch{await this.resolve(owner,messageId,id,check);await this.backing(d,link,check);check();return{descriptor:d,state:'available' as const,unsupported:true,previewReason:'The archive could not be listed within safe metadata limits. Nothing was extracted.'};}await this.resolve(owner,messageId,id,check);await this.backing(d,link,check);check();return{descriptor:d,state:'available' as const,zip};}
   if(d.kind==='image'&&d.status==='ready'){const image=this.deps.store.previewImage(id);return{descriptor:d,state:'available' as const,dataUrl:image.dataUrl};}
   if(d.kind==='text'||d.kind==='code'||d.kind==='document'){
    let text:Awaited<ReturnType<AttachmentStore['previewContent']>>;
    try{text=await this.deps.store.previewContent(id,0,64000);}
    catch{await this.resolve(owner,messageId,id,check);await this.backing(d,link,check);check();this.deps.store.readVerified(id,owner,MESSAGE_FILE_LIMITS.bytes);check();return{descriptor:d,state:'available' as const,unsupported:true,previewReason:'The file could not be previewed. You can save the original file.'};}
    await this.resolve(owner,messageId,id,check);await this.backing(d,link,check);check();return{descriptor:d,state:'available' as const,text:text.text,truncated:text.truncated};
   }
   return{descriptor:d,state:'available' as const,unsupported:true};
  }catch(error){if(action!=='stat'&&action!=='preview')throw error;return{descriptor:d,state:String(error).includes('CHANGED')?'changed' as const:'unavailable' as const};}
 }
}
