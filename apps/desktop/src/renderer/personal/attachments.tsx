import * as React from 'react';
import type { AttachmentDescriptor } from '@muse-code-desktop/shared-contracts';
import {Dialog} from '../primitives.js';
import { Icon } from '../primitives.js';

const PREVIEW_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function AttachmentChip({file,botId,onRemove,unavailable=false,staged=false}: {file:AttachmentDescriptor;botId?:string;onRemove?:()=>void;unavailable?:boolean;staged?:boolean}): React.ReactElement {
  const image=PREVIEW_TYPES.has(file.mediaType ?? '');
  const stagedImage=staged&&image&&(file.status===undefined||file.status==='ready');
  const [expanded,setExpanded]=React.useState(stagedImage),[url,setUrl]=React.useState<string|null>(null),[previewError,setPreviewError]=React.useState(false);
  const [modalOpen,setModalOpen]=React.useState(false),[text,setText]=React.useState<string|null>(null);
  const previewUrl=React.useRef<string|null>(null);
  React.useEffect(()=>{
    if((!expanded&&!modalOpen)||!botId||(!image&&!modalOpen)||typeof window==='undefined'||!window.muxPersonal)return;
    let live=true;let objectUrl:string|null=null;
    void window.muxPersonal.attachPreview({botId,id:file.id}).then(r=>{
      if(!live)return;
      if(r.ok&&r.value.id===file.id&&typeof r.value.text==='string'&&r.value.text.length<=256*1024){setText(r.value.text);return;}
      if(!r.ok||r.value.id!==file.id||!PREVIEW_TYPES.has(r.value.mediaType)||typeof r.value.base64!=='string'){setPreviewError(true);return;}
      if(r.value.base64.length>Math.ceil(1024*1024/3)*4){setPreviewError(true);return;}
      const binary=atob(r.value.base64);
      if(binary.length>1024*1024){setPreviewError(true);return;}
      const bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
      objectUrl=URL.createObjectURL(new Blob([bytes],{type:r.value.mediaType}));previewUrl.current=objectUrl;setUrl(objectUrl);
    }).catch(()=>{if(live)setPreviewError(true);});
    return ()=>{live=false;if(objectUrl&&previewUrl.current===objectUrl){URL.revokeObjectURL(objectUrl);previewUrl.current=null;}};
  },[expanded,modalOpen,botId,file.id,image]);
  return <span className="pm-attachment-chip">
    <button type="button" data-trigger-key={'pm-attachment-'+file.id} disabled={!botId||unavailable} title={file.displayName} onClick={()=>{setModalOpen(true);setPreviewError(false);}}><bdi>{file.displayName}</bdi></button>{modalOpen&&<Dialog title={file.displayName} triggerKey={'pm-attachment-'+file.id} onCancel={()=>setModalOpen(false)} wide><p>Local preview only — nothing has been sent. On Send, text/documents use disclosed extracted text; images require advertised native image support.</p>{file.warning&&<p>{file.warning}</p>}{text!==null?<pre dir="auto" tabIndex={0} style={{maxHeight:'45vh',overflow:'auto',whiteSpace:'pre-wrap'}}>{text}</pre>:url?<img src={url} alt={file.displayName} style={{maxHeight:'45vh',maxWidth:'100%'}}/>:<p role="status">{previewError?'Preview unavailable':'Loading preview…'}</p>}<button type="button" onClick={()=>setModalOpen(false)}>Close</button></Dialog>}<small>{file.kind ?? 'file'} · {Math.ceil(file.byteCount/1024)} KiB{unavailable ? ' · unavailable' : ''}</small>
    <Icon name={file.kind==='image'?'camera':file.kind==='code'?'code':'file-text'} size={13}/>
    {image&&botId&&!unavailable&&!stagedImage&&<button type="button" className="pm-attachment-preview-toggle" aria-expanded={expanded} aria-label={`${expanded?'Hide':'Preview'} ${file.displayName}`} onClick={()=>{const next=!expanded;setExpanded(next);if(!next)setUrl(null);setPreviewError(false);}}>{expanded?'Hide':'Preview'}</button>}
    {onRemove&&<button type="button" aria-label={'Remove '+file.displayName} onClick={onRemove}>×</button>}
    {expanded&&(url||!stagedImage)&&<span className={stagedImage?'pm-attachment-preview pm-attachment-preview-thumb':'pm-attachment-preview'} aria-live="polite">{url?<img src={url} alt={stagedImage?'':file.displayName} onError={()=>{if(previewUrl.current){URL.revokeObjectURL(previewUrl.current);previewUrl.current=null;}setUrl(null);setPreviewError(true);}}/>:previewError?<small>Preview unavailable</small>:<small>Loading preview…</small>}</span>}
  </span>;
}

export function AttachmentLabels({files,botId}: {files: readonly AttachmentDescriptor[];botId?:string}): React.ReactElement {
  const [missing,setMissing]=React.useState<readonly string[]>([]);const ids=files.map(f=>f.id).join(',');
  React.useEffect(()=>{if(!botId||typeof window==='undefined'||!window.muxPersonal)return;let live=true;void window.muxPersonal.attachStatus({botId,ids:ids.split(',')}).then(r=>{if(live&&r.ok)setMissing(r.value.filter(f=>!f.available).map(f=>f.id));});return ()=>{live=false;};},[botId,ids]);
  return <div className="pm-attachment-labels">{files.map(f=><AttachmentChip key={f.id} file={f} botId={botId} unavailable={missing.includes(f.id)}/>)}</div>;
}
export function usePersonalAttachments(botId: string, revision: number) {
  const [files,setFiles]=React.useState<AttachmentDescriptor[]>([]), [busy,setBusy]=React.useState(false), [error,setError]=React.useState<string|null>(null);
  const current=React.useRef(files);current.current=files;
  const intent=React.useRef<string|null>(null), generation=React.useRef(0);
  const api=typeof window==='undefined'?null:window.muxPersonal;
  const cancel=():void=>{const id=intent.current;intent.current=null;generation.current++;setBusy(false);if(id)void api?.attachCancel({botId,intentId:id});};
  React.useEffect(()=>{
    setFiles([]);setError(null);
    return ()=>{const id=intent.current;intent.current=null;generation.current++;if(id)void api?.attachCancel({botId,intentId:id});for(const f of current.current)void api?.attachRemove({botId,id:f.id});current.current=[];};
  },[botId,revision,api]);
  const prepare=async(selected?:readonly File[]):Promise<void>=>{
    if(!api||intent.current)return;
    if(current.current.length>=4||(selected&&selected.length+current.current.length>4)){setError('Select at most four attachments.');return;}
    const gen=generation.current,id='attach-'+crypto.randomUUID();intent.current=id;setBusy(true);setError(null);
    const added:AttachmentDescriptor[]=[];
    try {
      if(selected){
        for(const f of selected){
          if(f.size>5*1024*1024)throw Error('File exceeds 5 MiB. Text/code is limited to 256 KiB.');
          const bytes=new Uint8Array(await f.arrayBuffer());
          if(gen!==generation.current){for(const f of added)void api.attachRemove({botId,id:f.id});return;}
          let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
          const r=await api.attachBytes({botId,intentId:id,name:f.name||'clipboard.png',base64:btoa(binary)});
          if(!r.ok)throw Error(r.error.message);added.push(...r.value);
        }
      } else {const r=await api.attachPick({botId,intentId:id});if(!r.ok)throw Error(r.error.message);added.push(...r.value);}
      if(gen!==generation.current){for(const f of added)void api.attachRemove({botId,id:f.id});return;}
      if(current.current.length+added.length>4)throw Error('Select at most four attachments.');
      setFiles(prev=>[...prev,...added]);
    } catch(e){for(const f of added)void api.attachRemove({botId,id:f.id});if(gen===generation.current)setError(e instanceof Error?e.message:'Attachment preparation failed.');}
    finally {if(gen===generation.current){intent.current=null;setBusy(false);}}
  };
  const remove=async(id:string):Promise<void>=>{if(!api)return;const r=await api.attachRemove({botId,id});if(r.ok)setFiles(prev=>prev.filter(f=>f.id!==id));else setError(r.error.message);};
  return {files,busy,error,cancel,prepare,clear:()=>{current.current=[];setFiles([]);},
    picker:<button type="button" className="btn pm-attach" aria-label="Attach files" title="Attach images or UTF-8 text/code" disabled={busy} onClick={()=>void prepare()}><Icon name="paperclip" size={16}/></button>,
    shelf:<><div className="pm-attachment-labels">{files.map(f=><AttachmentChip key={f.id} file={f} botId={botId} staged onRemove={()=>void remove(f.id)}/>)}{busy&&<span className="pm-attach-preparing" role="status">Preparing… <button type="button" className="btn" onClick={cancel}>Cancel</button></span>}</div>{error&&<p role="alert" className="pm-attach-error">{error}</p>}</>,
    onPaste:(e:React.ClipboardEvent)=>{const selected=Array.from(e.clipboardData.files);if(selected.length){e.preventDefault();void prepare(selected);}},
    onDrop:(e:React.DragEvent)=>{const selected=Array.from(e.dataTransfer.files);if(selected.length){e.preventDefault();void prepare(selected);}},
  };
}
