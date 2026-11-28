import {useEffect,useMemo,useRef,useState} from 'react';
import {Dialog} from './primitives.js';
import type {AppCommand} from './app-menus.js';
export function shortcutCommand(e:Pick<KeyboardEvent,'code'|'key'|'ctrlKey'|'metaKey'|'shiftKey'|'altKey'|'isComposing'|'keyCode'>):string|undefined {
  if(e.isComposing||e.keyCode===229||e.altKey)return undefined;
  if(!e.ctrlKey&&!e.metaKey)return ({F1:'help-shortcuts',F11:'fullscreen'} as Record<string,string>)[e.code||e.key];
  const code=e.code||({78:'KeyN',66:'KeyB',75:'KeyK',70:'KeyF',80:'KeyP',192:'Backquote',187:'Equal',189:'Minus',48:'Digit0'} as Record<number,string>)[e.keyCode]||({n:'KeyN',b:'KeyB',k:'KeyK',f:'KeyF',p:'KeyP','`':'Backquote','=':'Equal','-':'Minus','0':'Digit0'} as Record<string,string>)[e.key.toLowerCase()];
  return (e.shiftKey?{KeyP:'command-palette',KeyF:'focus-mode'}:{KeyN:'new-chat',KeyB:'toggle-sidebar',KeyK:'search',KeyF:'current-find',Backquote:'terminal',Equal:'zoom-in',Minus:'zoom-out',Digit0:'zoom-reset'} as Record<string,string>)[code];
}
export function CommandPalette({commands,onClose}:{commands:readonly AppCommand[];onClose:()=>void}):React.ReactElement {
  const [query,setQuery]=useState(''),[index,setIndex]=useState(0);
  const rows=commands.filter(c=>c.id!=='command-palette'&&c.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const chosen=Math.min(index,Math.max(0,rows.length-1));
  const run=(c:AppCommand|undefined)=>{if(c?.enabled){onClose();c.run();}};
  return <Dialog title="Command palette" triggerKey="menu-view" onCancel={onClose}>
    <input className="command-query" aria-label="Find an app command" role="combobox" aria-controls="command-results" aria-expanded="true" aria-activedescendant={rows[chosen]?`app-command-${rows[chosen].id}`:undefined} value={query} onChange={e=>{setQuery(e.target.value);setIndex(0);}} onKeyDown={e=>{if(e.nativeEvent.isComposing)return;if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();setIndex(rows.length?(chosen+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length:0);}if(e.key==='Enter'){e.preventDefault();run(rows[chosen]);}}}/>
    <ul className="command-results" id="command-results" role="listbox" aria-label="App commands">{rows.map((c,i)=><li key={c.id} id={`app-command-${c.id}`} role="option" aria-selected={i===chosen} aria-disabled={!c.enabled}><button type="button" disabled={!c.enabled} tabIndex={-1} onClick={()=>run(c)}><span>{c.label}</span><kbd>{c.hint}</kbd></button></li>)}</ul>
    {!rows.length&&<p role="status">No commands match.</p>}
  </Dialog>;
}
export interface FindMessage {id:string;text:string}
export function findMessageHits(messages:readonly FindMessage[],query:string):{id:string;offset:number;excerpt:string}[]{
  const q=query.trim().toLocaleLowerCase();if(!q)return [];
  const result:{id:string;offset:number;excerpt:string}[]=[];
  for(const m of messages){const text=m.text.slice(0,200_000).toLocaleLowerCase();let from=0,at:number;while((at=text.indexOf(q,from))>=0){result.push({id:m.id,offset:at,excerpt:m.text.slice(Math.max(0,at-35),at+q.length+65)});if(result.length===2000)return result;from=at+q.length;}}
  return result;
}
export function CurrentChatFind({owner,messages,onClose}:{owner:string;messages:readonly FindMessage[];onClose:()=>void}):React.ReactElement {
  const [query,setQuery]=useState(''),[index,setIndex]=useState(0),input=useRef<HTMLInputElement>(null);
  const hits=useMemo(()=>findMessageHits(messages,query),[messages,query]);
  const current=hits[Math.min(index,Math.max(0,hits.length-1))];
  useEffect(()=>{input.current?.focus();setIndex(0);},[owner]);
  useEffect(()=>{
    if(!current)return;
    const target=Array.from(document.querySelectorAll<HTMLElement>('[data-turn-id]')).find(el=>el.dataset.turnId===current.id);
    if(!target)return;target.setAttribute('data-find-active','true');target.scrollIntoView({block:'center',behavior:'instant'});
    // Highlight display text without modifying message content or React's DOM.
    const H=(window as unknown as {Highlight?:new (...ranges:Range[])=>unknown}).Highlight;
    const highlights=(CSS as unknown as {highlights?:Map<string,unknown>}).highlights;
    if(H&&highlights){const walker=document.createTreeWalker(target,NodeFilter.SHOW_TEXT),nodes:Text[]=[];let n:Node|null;while((n=walker.nextNode()))nodes.push(n as Text);const display=nodes.map(n=>n.data).join(''),q=query.trim().toLocaleLowerCase();const ranges:Range[]=[];let from=0,at:number;while(q&&(at=display.toLocaleLowerCase().indexOf(q,from))>=0&&ranges.length<200){let offset=0;const range=document.createRange();for(const node of nodes){const end=offset+node.length;if(at>=offset&&at<end)range.setStart(node,at-offset);if(at+q.length>offset&&at+q.length<=end){range.setEnd(node,at+q.length-offset);break;}offset=end;}ranges.push(range);from=at+q.length;}highlights.set('chat-find',new H(...ranges));}
    return()=>{target.removeAttribute('data-find-active');highlights?.delete('chat-find');};
  },[current?.id,current?.offset,query]);
  const move=(by:number)=>setIndex(hits.length?(index+by+hits.length)%hits.length:0);
  return <section className="current-find" role="search" aria-label="Find in current chat" onKeyDown={e=>{if(e.nativeEvent.isComposing)return;if(e.key==='Escape'){e.stopPropagation();onClose();}if(e.key==='Enter'){e.preventDefault();move(e.shiftKey?-1:1);}}}>
    <div><input ref={input} aria-label="Find in current chat" placeholder="Find in current chat" value={query} onChange={e=>{setQuery(e.target.value);setIndex(0);}}/><span aria-live="polite">{hits.length?`${Math.min(index+1,hits.length)} of ${hits.length}${hits.length===2000?'+':''}`:'0 matches'}</span><button type="button" title="Previous match (Shift+Enter)" aria-label="Previous match" disabled={!hits.length} onClick={()=>move(-1)}>↑</button><button type="button" title="Next match (Enter)" aria-label="Next match" disabled={!hits.length} onClick={()=>move(1)}>↓</button><button type="button" title="Close find (Escape)" aria-label="Close find" onClick={onClose}>×</button></div>
    {current&&<small>{current.excerpt}</small>}
  </section>;
}
