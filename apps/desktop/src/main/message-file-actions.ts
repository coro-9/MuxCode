import {BrowserWindow,dialog,shell,clipboard,type IpcMainInvokeEvent} from 'electron';
import {createHash,randomUUID} from 'node:crypto';
import {lstat,open,rename,unlink} from 'node:fs/promises';
import {basename,dirname,extname,join,resolve} from 'node:path';
import type {MessageFiles} from './message-files.js';
import {owned} from './muxboost/owned-paths.js';

/** Explicit response export uses persisted text, never renderer content or model paths. */
export async function exportResponseAction(files:MessageFiles,event:IpcMainInvokeEvent,owner:string,messageId:string,check:()=>void){
 const parent=BrowserWindow.fromWebContents(event.sender);if(!parent)throw Error('FILE_WINDOW_UNAVAILABLE');
 const initial=await files.responseText(owner,messageId,check);check();
 const chosen=await dialog.showSaveDialog(parent,{title:'Export response text as TXT',defaultPath:'response.txt',filters:[{name:'Text document',extensions:['txt']}],properties:['showOverwriteConfirmation','createDirectory']});check();
 if(chosen.canceled||!chosen.filePath)return{cancelled:true};
 const value=await files.responseText(owner,messageId,check);if(value.sha256!==initial.sha256)throw Error('RESPONSE_CHANGED');
 const target=resolve(chosen.filePath),folder=dirname(target);if(extname(target).toLowerCase()!=='.txt')throw Error('RESPONSE_EXPORT_EXTENSION');await owned(folder,target);check();
 const stat=async()=>{try{const s=await lstat(target);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw Error('FILE_SAVE_LINK');return s;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw e;}};
 const before=await stat(),temp=join(folder,'.muxcode-export-'+randomUUID()+'.tmp');let created=false;
 try{await owned(folder,temp);check();const out=await open(temp,'wx',0o600);created=true;try{check();await out.writeFile(value.bytes);check();await out.sync();}finally{await out.close();}
  await owned(folder,target);check();const current=await stat();check();if(before?(!current||current.ino!==before.ino||current.dev!==before.dev||current.mtimeMs!==before.mtimeMs||current.size!==before.size):!!current)throw Error('FILE_SAVE_TARGET_CHANGED');
  if((await files.responseText(owner,messageId,check)).sha256!==value.sha256)throw Error('RESPONSE_CHANGED');check();await rename(temp,target);created=false;
  check();const verify=await open(target,'r');try{check();const st=await verify.stat();check();const bytes=await verify.readFile();check();if(st.nlink!==1||createHash('sha256').update(bytes).digest('hex')!==value.sha256)throw Error('FILE_SAVE_VERIFY');}finally{await verify.close();}
  return{saved:true,sha256:value.sha256};
 }finally{if(created)try{await owned(folder,temp);await unlink(temp);}catch{/* No unrelated cleanup. */}}
}

/** Native-selected destination only; never a renderer-supplied filesystem path. */
export async function messageFileAction(files:MessageFiles,event:IpcMainInvokeEvent,r:{owner:string;messageId:string;id:string;action:'stat'|'preview'|'save'|'reveal'|'open'|'copy';page:number},check:()=>void){
 const read=(action:'stat'|'preview'|'bytes'|'reveal')=>files.access(r.owner,r.messageId,r.id,action,r.page,check);
 if(r.action==='stat'||r.action==='preview')return read(r.action);
 if(r.action==='copy'){const preview=await read('preview');check();if(preview.state!=='available'||typeof preview.text!=='string')throw Error('FILE_COPY_UNAVAILABLE');await clipboard.writeText(preview.text);check();const copied=await clipboard.readText();check();if(copied!==preview.text)throw Error('FILE_COPY_UNAVAILABLE');return{copied:true};}
 if(r.action==='reveal'){const result=await read('reveal');check();if(!result.path)throw Error('FILE_UNAVAILABLE');shell.showItemInFolder(result.path);return{retained:result.retained};}
 const parent=BrowserWindow.fromWebContents(event.sender);if(!parent)throw Error('FILE_WINDOW_UNAVAILABLE');
 const initial=await read('bytes');check();if(!initial.bytes||!initial.name)throw Error('FILE_UNAVAILABLE');
 const extension=extname(initial.name).toLowerCase(),safeExternal=['.txt','.md','.pdf','.docx','.png','.jpg','.jpeg','.gif','.webp'];
 if(r.action==='open'&&(!safeExternal.includes(extension)||!initial.descriptor||!['text','code','document','image'].includes(initial.descriptor.kind??'text')))throw Error('FILE_EXTERNAL_TYPE_DENIED');
 const chosen=await dialog.showSaveDialog(parent,{title:r.action==='open'?'Save a copy to open externally':'Save a copy',defaultPath:basename(initial.name),properties:['showOverwriteConfirmation','createDirectory']});check();
 if(chosen.canceled||!chosen.filePath)return{cancelled:true};
 const result=await read('bytes');check();if(!result.bytes||result.sha256!==initial.sha256)throw Error('FILE_CHANGED');
 const target=resolve(chosen.filePath),folder=dirname(target);if(r.action==='open'&&extname(target).toLowerCase()!==extension)throw Error('FILE_EXTERNAL_EXTENSION_DENIED');await owned(folder,target);check();
 // The native dialog confirms replacement. Snapshot the exact existing destination;
 // a link, replacement or folder change during the operation fails closed.
 let before:Awaited<ReturnType<typeof lstat>>|undefined;
 try{before=await lstat(target);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1)throw Error('FILE_SAVE_LINK');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
 const temp=join(folder,'.muxcode-save-'+randomUUID()+'.tmp');let created=false;
 try{await owned(folder,temp);check();const f=await open(temp,'wx',0o600);created=true;try{check();await f.writeFile(result.bytes);check();await f.sync();}finally{await f.close();}
  await owned(folder,target);check();let current:Awaited<ReturnType<typeof lstat>>|undefined;try{current=await lstat(target);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  if(before?(!current||current.ino!==before.ino||current.dev!==before.dev||current.mtimeMs!==before.mtimeMs||current.size!==before.size):!!current)throw Error('FILE_SAVE_TARGET_CHANGED');
  const live=await read('stat');if(live.state!=='available')throw Error('FILE_CHANGED');check();await rename(temp,target);created=false;
  check();const verify=await open(target,'r');try{check();const st=await verify.stat();check();const bytes=await verify.readFile();check();if(st.nlink!==1||createHash('sha256').update(bytes).digest('hex')!==result.sha256)throw Error('FILE_SAVE_VERIFY');}finally{await verify.close();}
  if(r.action==='open'){
   const decision=await dialog.showMessageBox(parent,{type:'question',buttons:['Open saved copy','Cancel'],defaultId:1,cancelId:1,message:'Open this saved copy in its default application?',detail:basename(target)+'\nExternal applications have their own security and network settings.'});check();if(decision.response!==0)return{saved:true,sha256:result.sha256,opened:false};
   await owned(folder,target);check();const f=await open(target,'r');try{check();const st=await f.stat();check();const bytes=await f.readFile();check();if(st.nlink!==1||createHash('sha256').update(bytes).digest('hex')!==result.sha256)throw Error('FILE_CHANGED');}finally{await f.close();}check();const error=await shell.openPath(target);if(error)throw Error('FILE_EXTERNAL_OPEN_FAILED');return{saved:true,sha256:result.sha256,opened:true};
  }
  return{saved:true,sha256:result.sha256};
 }finally{if(created)try{await owned(folder,temp);await unlink(temp);}catch{/* Preserve a refused cleanup; never remove an unrelated file. */}}
}
