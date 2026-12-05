import {realpathSync} from 'node:fs';
import {relative,isAbsolute} from 'node:path';
import {AttachmentScopes,registerOwnedAttachmentIpc} from './attachment-ownership.js';
import {updateConversation} from '@muse-code-desktop/domain/projects';
import {DEFAULT_UNREFERENCED_RETENTION_MS,type AttachmentStore} from './attachments.js';
import {checkTurnBudget} from './turn-input.js';
import {pickAttachmentFiles} from './attachment-picker.js';
import {registerPdfIpc} from './pdf-ipc.js';
export function registerScopedAttachmentIpc(ipc:any,store:()=>AttachmentStore,scopes:AttachmentScopes,dialog:any,saveRegistry:(reg:any)=>Promise<void>,privateRoot?:string){
 registerOwnedAttachmentIpc(ipc,store,scopes);
 // One bounded MAIN-owned lifecycle pass. No renderer-triggered sweep; no owner directory is swept by campaign tests.
 const maintenance=setTimeout(()=>{void scopes.cleanupContext().then(context=>{const result=store().reclaimStaleTemps(context,{dryRun:false});console.info('ATTACHMENT_TEMP_MAINTENANCE',JSON.stringify(result));}).catch(()=>console.warn('ATTACHMENT_TEMP_MAINTENANCE_REFUSED'));},30000);maintenance.unref?.();
 const senders=new Set<number>();
 ipc.handle('attach:view',(e:any,kind:unknown,id:unknown,project:unknown,generation:unknown)=>{if(!senders.has(e.sender.id)){senders.add(e.sender.id);e.sender.once('destroyed',()=>{scopes.closeSender(e.sender.id);senders.delete(e.sender.id);});e.sender.on('did-start-navigation',(_event:unknown,_url:unknown,_place:unknown,mainFrame:unknown)=>{if(mainFrame===true)scopes.closeSender(e.sender.id);});}return scopes.open(e,kind,id,project,generation);});
 const validateStage=async(e:any,owner:unknown,token:unknown,stage:()=>any)=>{const s=await scopes.capture(e,token,owner);if(s.context.staged.size>=32)throw Error('ATTACH_DRAFT_LIMIT');const staged=stage();try{const d=await store().validateForAdmission(staged);scopes.current(s.context);scopes.staged(s.context,d.id);return d;}catch(error){try{store().remove(staged.id);}catch{}throw error;}};
 ipc.handle('attach:pickFiles',(e:any)=>{if(!e.senderFrame)throw Error('IPC_SENDER');return pickAttachmentFiles(dialog);});
 ipc.handle('attach:stageText',(e:any,owner:unknown,text:unknown,name:unknown,token:unknown)=>{if(typeof text!=='string'||text.length>8*1024*1024||typeof name!=='string'||name.length>256)throw Error('IPC_ARG');return validateStage(e,owner,token,()=>store().stageText(owner as string,text,name));});
 ipc.handle('attach:stageFile',(e:any,owner:unknown,p:unknown,name:unknown,token:unknown)=>{if(typeof p!=='string'||p.length>32767||(name!==undefined&&(typeof name!=='string'||name.length>256)))throw Error('IPC_ARG');if(privateRoot){const rel=relative(realpathSync(privateRoot),realpathSync(p));if(!rel||(!rel.startsWith('..')&&!isAbsolute(rel)))throw Error('ATTACH_PRIVATE_SOURCE: Use the scoped conversation file grant.');}return validateStage(e,owner,token,()=>store().stageFile(p,owner as string,name as string|undefined));});
 ipc.handle('attach:stageBytes',(e:any,owner:unknown,name:unknown,base64:unknown,token:unknown)=>{if(typeof name!=='string'||name.length>256||typeof base64!=='string'||base64.length>32*1024*1024||(/\.(pdf|docx|xlsx)$/i.test(name)&&base64.length>Math.ceil(5*1024*1024/3)*4))throw Error('DOCUMENT_INPUT_LIMIT');return validateStage(e,owner,token,()=>store().stageBytes(name,new Uint8Array(Buffer.from(base64,'base64')),owner as string));});
 for(const channel of['Text','Image','Media'] as const)ipc.handle('attach:preview'+channel,async(e:any,id:unknown,owner:unknown,...args:any[])=>{const token=args.pop(),s=await scopes.authorize(e,token,id,store(),owner);let result;if(channel==='Text'){const[o,n]=args;if((o!==undefined&&(!Number.isInteger(o)||o<0))||(n!==undefined&&(!Number.isInteger(n)||n<=0||n>64000)))throw Error('IPC_ARG');result=await store().previewContent(id as string,o,n);}else result=channel==='Image'?await store().previewImage(id as string):await store().previewMedia(id as string,owner as string);const latest=await scopes.authorize(e,token,id,store(),owner);if(latest.descriptor.sha256!==s.descriptor.sha256)throw Error('ATTACH_CHANGED');return result;});
 registerPdfIpc(ipc,store,scopes);
 // Sent markers are main lifecycle facts. Renderer-selected turn IDs are never accepted.
 ipc.handle('attach:recordSent',()=>{throw Error('ATTACH_SENT_INTERNAL');});
 ipc.handle('attach:budget',async(e:any,ids:unknown,token:unknown)=>{if(!Array.isArray(ids)||ids.length>32)throw Error('IPC_ARG');const ds=[];for(const id of ids)ds.push((await scopes.authorize(e,token,id,store())).descriptor);return checkTurnBudget(ds);});
 const candidates=async(e:any,token:unknown)=>{const s=await scopes.capture(e,token),refs=new Set(s.registry.conversations.flatMap(c=>[...c.attachments]));const rows=store().candidates(Date.now(),DEFAULT_UNREFERENCED_RETENTION_MS).filter(d=>{try{const v=store().describe(d.id);return v.ownerId===s.context.ownerId&&!s.context.staged.has(d.id)&&!refs.has(d.id)&&!(v.sentTurnIds?.length)&&!store().held(d.id);}catch{return false;}});scopes.current(s.context);return rows;};
 ipc.handle('attach:candidates',(e:any,_age:unknown,token:unknown)=>candidates(e,token));
 ipc.handle('attach:purge',async(e:any,ids:unknown,token:unknown)=>{if(!Array.isArray(ids)||ids.length>32||ids.some(x=>typeof x!=='string'))throw Error('IPC_ARG');const s=await scopes.capture(e,token),allowed=new Set((await candidates(e,token)).filter(x=>x.purgeable).map(x=>x.id)),refused:string[]=[],accepted:string[]=[];for(const id of new Set(ids as string[])){if(!allowed.has(id)){refused.push(id);continue;}try{const d=store().describe(id);if(d.ownerId!==s.context.ownerId||d.sentTurnIds?.length||store().held(id)||s.context.staged.has(id))throw Error('ATTACH_OWNER');accepted.push(id);}catch{refused.push(id);}}scopes.current(s.context);const result=store().purge(accepted);return{purged:result.purged,refused:[...refused,...result.refused]};});
 ipc.handle('attach:sweep',()=>{throw Error('ATTACH_CLEANUP_INTERNAL');});
 // One empty conversation created by first Send adopts this window's own unsent draft snapshots.
 ipc.handle('attach:commitDraft', async (e:any, conversationId:unknown, token:unknown, selected:unknown) => {
   const s = await scopes.capture(e,token);
   if (s.context.kind !== 'draft' || typeof conversationId !== 'string') throw Error('ATTACH_OWNER');
   const c = s.registry.conversations.find(c=>c.id===conversationId);
   const project = s.registry.projects.find(p=>p.id===c?.projectId);
   if (!c || c.messages.length || c.attachments.length || (project?.id??null)!==s.context.projectId) throw Error('ATTACH_OWNER');
   if (!Array.isArray(selected) || selected.length > 32 || new Set(selected).size !== selected.length) throw Error('IPC_ARG');
   const ids: string[] = [];
   for (const id of selected) {
     if (typeof id !== 'string' || !s.context.staged.has(id)) throw Error('ATTACH_OWNER');
     const descriptor = store().describe(id);
     if (descriptor.ownerId !== s.context.ownerId || descriptor.sentTurnIds?.length) throw Error('ATTACH_OWNER');
     ids.push(id);
   }
   scopes.current(s.context);
   const moved:string[] = [];
   try {
     for (const id of ids) {
       store().reassignDraft(id,s.context.ownerId,conversationId);
       moved.push(id);
     }
     await saveRegistry(updateConversation(s.registry,c.id,{attachments:ids}));
   } catch (error) {
     for (const id of moved) store().restoreDraftOwner(id,conversationId,s.context.ownerId);
     throw error;
   }
   for (const id of ids) s.context.staged.delete(id);
   return ids;
 });
}
