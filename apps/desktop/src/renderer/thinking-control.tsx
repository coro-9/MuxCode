import {useEffect,useRef,useState} from 'react';
import type {ReasoningCapability,ReasoningSelection} from '@muse-code-desktop/shared-contracts';
export interface ThinkingControlProps {
  owner:string; capability?:ReasoningCapability; selection:ReasoningSelection;
  pending:boolean; unconfigured?:boolean; error?:string|null; onCommit:(selection:ReasoningSelection)=>void;
}
export function ThinkingControl({owner,capability:c,selection,pending,unconfigured,error,onCommit}:ThinkingControlProps):React.ReactElement {
  const options=c?.status==='supported'?c.options:[];
  const selected=selection.mode==='native'?options.findIndex(o=>o.nativeValue===selection.nativeValue):-1;
  const [preview,setPreview]=useState(selected<0?0:selected);
  const dirty=useRef(false);
  useEffect(()=>{dirty.current=false;setPreview(selected<0?0:selected);},[owner,selected]);
  const commit=()=>{if(dirty.current&&!pending&&options[preview]){dirty.current=false;onCommit({mode:'native',nativeValue:options[preview].nativeValue});}};
  const automatic=selection.mode==='providerDefault';
  return <section className="thinking-control" aria-label="Thinking" aria-busy={pending}>
    <div className="thinking-heading"><strong>Thinking</strong><span>{pending?'Saving…':!options.length?'Model-managed':unconfigured?'Native session setting':automatic?'Provider default':options[selected]?.label??'Selection unavailable'}</span></div>
    {options.length>0?<>
      <button type="button" className="thinking-auto" aria-pressed={automatic&&!unconfigured} disabled={pending||c?.reset==='unavailable'} onClick={()=>{dirty.current=false;onCommit({mode:'providerDefault'});}}>Auto · Provider default{c?.defaultNativeValue?` (${options.find(o=>o.nativeValue===c.defaultNativeValue)?.label??c.defaultNativeValue})`:''}</button>
      <input type="range" min={0} max={options.length-1} step={1} value={preview} disabled={pending} aria-label="Native thinking level" aria-valuetext={options[preview]?.label} onChange={e=>{dirty.current=true;setPreview(Number(e.target.value));}} onPointerUp={commit} onKeyUp={e=>{if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(e.key))commit();}} onBlur={commit}/>
      <div className="thinking-ticks">{options.map((o,index)=><button key={o.nativeValue} type="button" disabled={pending} aria-pressed={!automatic&&selected===index} title={o.description??o.label} onClick={()=>{dirty.current=false;setPreview(index);onCommit({mode:'native',nativeValue:o.nativeValue});}}>{o.label}</button>)}</div>
      <small>Applies to the next turn.{c?.reset==='unavailable'?' This connection cannot confirm an Auto reset.':''}</small>
    </>:<p className="muted">{c?.reason??'Select a connected model to inspect its native thinking controls.'}</p>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
