// Presentation inspired by assistant-ui MermaidDiagram (MIT). Uses MuxCode's
// existing Dialog, bounded pan, local fonts, and an audited SVG sanitizer.
import * as React from 'react';
import {useMemo,useState,useRef,useId} from 'react';
import {renderMermaidSVG,parseMermaid} from 'beautiful-mermaid';
import {Dialog} from './primitives.js';
import {CodeBlock,CopyContent} from './rich-response.js';
import {diagramSourceError} from './rich-chart-data.js';
import {sanitizeDiagramSvg} from './rich-svg.js';
import type {CodeProjection} from './rich-content.js';
const bound=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));
export default function RichDiagram({block}:{block:CodeProjection}):React.ReactElement {
  const id='diagram-'+useId().replace(/[^a-z0-9]/gi,'');
  const [open,setOpen]=useState(false),[scale,setScale]=useState(1),[pan,setPan]=useState({x:0,y:0});
  const drag=useRef<{x:number;y:number;px:number;py:number}|null>(null);
  const result=useMemo(()=>{
    const error=diagramSourceError(block.source);if(error)return {error};
    try {
      if(!block.source.trimStart().startsWith('sequenceDiagram')){const graph=parseMermaid(block.source);if(graph.nodes.size>80||graph.edges.length>120)throw Error('Diagram exceeds 80 nodes or 120 edges.');}
      const svg=renderMermaidSVG(block.source,{bg:'var(--surface)',fg:'var(--text)',transparent:true});
      return {svg:sanitizeDiagramSvg(svg,id)};
    }catch{return {error:'Diagram could not be rendered. View the source below.'};}
  },[block.source,id]);
  const reset=()=>{setScale(1);setPan({x:0,y:0});};
  const zoom=(delta:number)=>setScale(s=>bound(s+delta,.5,4));
  if(!result.svg)return <div><p role="status">{result.error}</p><CodeBlock block={block} streaming={false}/></div>;
  const controls=<div className="rich-diagram-controls"><button type="button" title="Zoom out" onClick={()=>zoom(-.25)} aria-label="Zoom out">−</button><output aria-live="polite">{Math.round(scale*100)}%</output><button type="button" title="Zoom in" onClick={()=>zoom(.25)} aria-label="Zoom in">+</button><button type="button" onClick={reset}>Reset</button></div>;
  const drawing=<div className="rich-diagram-svg" style={{transform:`translate(${pan.x}px, ${pan.y}px) scale(${scale})`}} dangerouslySetInnerHTML={{__html:result.svg}}/>;
  return <section className="rich-diagram" data-block-id={block.id} data-provenance="model-text"><div className="msg-code-head"><strong>Diagram</strong><span className="rich-spacer"/>{controls}<button type="button" data-trigger-key={id} onClick={()=>{reset();setOpen(true);}}>Expand diagram</button><CopyContent text={block.source} label="Copy source"/></div>
    {!open&&<div className="rich-diagram-inline">{drawing}</div>}
    <details><summary>View Mermaid source</summary><pre>{block.source}</pre></details>
    {open&&<Dialog title="Diagram" triggerKey={id} onCancel={()=>{setOpen(false);reset();}} wide><div className="rich-diagram-expanded"><div className="row">{controls}<button type="button" onClick={()=>{setOpen(false);reset();}}>Close</button></div><div className="rich-diagram-viewport" tabIndex={0} role="region" aria-label="Diagram viewer. Plus and minus zoom; arrows pan; Home resets." onKeyDown={e=>{if(e.key==='+'||e.key==='='){e.preventDefault();zoom(.25);}else if(e.key==='-'){e.preventDefault();zoom(-.25);}else if(e.key==='Home'){e.preventDefault();reset();}else if(e.key.startsWith('Arrow')){e.preventDefault();setPan(p=>({x:bound(p.x+(e.key==='ArrowRight'?30:e.key==='ArrowLeft'?-30:0),-500,500),y:bound(p.y+(e.key==='ArrowDown'?30:e.key==='ArrowUp'?-30:0),-500,500)}));}}} onWheel={e=>{e.stopPropagation();zoom(e.deltaY<0?.1:-.1);}} onPointerDown={e=>{if(e.button!==0)return;e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:e.clientX,y:e.clientY,px:pan.x,py:pan.y};}} onPointerMove={e=>{const d=drag.current;if(d)setPan({x:bound(d.px+e.clientX-d.x,-500,500),y:bound(d.py+e.clientY-d.y,-500,500)});}} onPointerUp={()=>{drag.current=null;}} onPointerCancel={()=>{drag.current=null;}}>{drawing}</div></div></Dialog>}
  </section>;
}
