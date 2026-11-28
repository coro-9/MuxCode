import * as React from 'react';
import {useState,useEffect,useId,useRef} from 'react';
import {Dialog} from './primitives.js';
import {CopyContent} from './rich-response.js';
type Info=Awaited<ReturnType<Window['museCode']['conversationFile']>>;
export function FileCard({path,conversationId}:{path:string;conversationId?:string}):React.ReactElement {
  const [info,setInfo]=useState<Info|null>(null),[preview,setPreview]=useState<Info|null>(null),[error,setError]=useState('');
  const owner=JSON.stringify([conversationId,path]),ownerRef=useRef(owner);ownerRef.current=owner;
  const trigger='file-'+useId().replace(/:/g,'');
  useEffect(()=>{let current=true;setInfo(null);setPreview(null);setError('');if(conversationId)void window.museCode.conversationFile(conversationId,path,'stat').then(i=>{if(current)setInfo(i);},()=>{if(current)setError('File availability could not be checked.');});return()=>{current=false;};},[conversationId,path]);
  const action=async(kind:'preview'|'reveal')=>{if(!conversationId)return;try{const result=await window.museCode.conversationFile(conversationId,path,kind);if(ownerRef.current!==owner)return;setInfo(result);if(result.available&&kind==='preview')setPreview(result);}catch{if(ownerRef.current===owner)setError('File could not be opened.');}};
  return <div className="rich-file-card"><code>{path}</code><small>{info?`${info.type} · ${info.available?`${info.size?.toLocaleString()??'Unknown'} bytes`:info.reason}`:conversationId?'Checking availability…':'Availability unknown'}</small>{info?.available&&<span className="row">{info.canPreview&&<button type="button" data-trigger-key={trigger} onClick={()=>void action('preview')}>Open preview</button>}<button type="button" onClick={()=>void action('reveal')}>Reveal</button></span>}{error&&<span role="status">{error}</span>}{preview&&<Dialog title={preview.name} triggerKey={trigger} onCancel={()=>setPreview(null)} wide><pre className="rich-file-preview" dir="ltr">{preview.text}</pre>{preview.truncated&&<p>Preview truncated to 64 KB.</p>}<CopyContent text={preview.text??''}/><button type="button" onClick={()=>setPreview(null)}>Close</button></Dialog>}</div>;
}
