import { mountCharacter } from './approved-artwork.mjs';

// Presentation only. This module cannot invoke a model, run a tool or change a task.
let sequence = 0;
const SCOPE_KEYS = ['projectId', 'jobId', 'botId', 'invocationId', 'generation'];
const PUBLIC_KINDS = new Set(['assistant-text','stdout','stderr','tool-result','status']);
const STATES = {
  ready:   { skin:'ready', label:'Ready', color:'#91bbdc' },
  standby: { skin:'standby', label:'Standby', color:'#8ea3bd' },
  working: { skin:'working', label:'Working', color:'#6bdec0' },
  waiting: { skin:'waiting', label:'Waiting', color:'#f3c184' },
  stopping:{ skin:'waiting', label:'Stopping…', color:'#f3c184' },
  stopped: { skin:'stopped', label:'Stopped', color:'#a4adbc' },
  // Paused is powered but low-energy — its own skin keeps it distinct from
  // a fully stopped seat (no grayscale, lowered 'waiting' eyes, dim lights).
  paused:  { skin:'paused', label:'Paused by office', color:'#a4adbc' },
  error:   { skin:'waiting', label:'Error', color:'#f294a5' },
};
function sameScope(a,b) {
  return Boolean(a && b && SCOPE_KEYS.every(k => a[k] !== undefined && a[k] !== null && a[k] === b[k]));
}
function validScope(s) {
  return Boolean(s && SCOPE_KEYS.every(k=>s[k] !== undefined && s[k] !== null));
}
/** Input MUST already be redacted by the existing Host output boundary. */
export function selectPublicLines(scope, rows = []) {
  if (!validScope(scope)) return [];
  const seen = new Set();
  const lines=[];
  for (const row of rows.slice(-128)) {
    if (!row || row.renderSafe !== true || !sameScope(scope,row.scope) || !PUBLIC_KINDS.has(row.kind)) continue;
    if (typeof row.id !== 'string' || seen.has(row.id) || typeof row.text !== 'string') continue;
    seen.add(row.id);
    // No HTML, escape sequences, hidden reasoning, or arbitrary provider object dumping.
    const plain = row.text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'');
    const bounded = plain.length > 4096 ? '…'+plain.slice(-4096) : plain;
    for (const line of bounded.split(/\r\n|\r|\n/)) {
      if (line.length) lines.push(line.length > 240 ? line.slice(0,239)+'…' : line);
    }
  }
  return lines.slice(-5);
}
function element(doc,tag,cls,text) {
  const n=doc.createElement(tag); if(cls)n.className=cls; if(text !== undefined)n.textContent=text; return n;
}
const SVG_NS='http://www.w3.org/2000/svg';
const FEEDBACK_KINDS=new Set(['success','failure','heart']);
const FEEDBACK_MS=1900;
function svgNode(doc,tag,attrs) {
  const n=doc.createElementNS(SVG_NS,tag); for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v)); return n;
}
// Screen-face expression layer. The approved master drawing is NOT edited:
// at mount the existing awake eyes are wrapped in a geometry-neutral group
// (gaze shift without fighting the blink transform), the existing mouth is
// tagged, and a glyph overlay (✓ × ♥ ?) is appended inside the SAME face
// group so it rides the head motion and stays clipped to the visor area.
function decorateFace(doc,svg,prefix) {
  const awake=svg.querySelector('.awake-eyes'); const face=awake?.parentNode;
  if(!awake || !face)return;
  const look=svgNode(doc,'g',{class:'eye-look'}); face.insertBefore(look,awake); look.append(awake);
  for(const p of face.querySelectorAll('path'))if((p.getAttribute('d')||'').startsWith('M257 181'))p.setAttribute('class','face-mouth');
  const glow=`url(#${prefix}softGlow)`;
  const line={fill:'none',stroke:'var(--face)','stroke-width':8,'stroke-linecap':'round','stroke-linejoin':'round',filter:glow};
  const glyph=(kind,children)=>{const g=svgNode(doc,'g',{class:'glyph glyph-'+kind});g.append(...children);return g;};
  const layer=svgNode(doc,'g',{class:'face-glyph','aria-hidden':'true'});
  layer.append(
    glyph('success',[svgNode(doc,'path',{d:'M241 157 L257 173 L288 140',...line})]),
    glyph('failure',[svgNode(doc,'path',{d:'M247 140 L280 173 M280 140 L247 173',...line})]),
    glyph('heart',[svgNode(doc,'path',{d:'M263 177 C242 164 237 151 244 143 C251 136 259 139 263 147 C267 139 275 136 282 143 C289 151 284 164 263 177Z',fill:'var(--face)',filter:glow})]),
    glyph('question',[svgNode(doc,'path',{d:'M256 139 C256 131 270 131 270 139 C270 146 263 146 263 153',...line,'stroke-width':4.5}),svgNode(doc,'circle',{cx:263,cy:162,r:2.8,fill:'var(--face)'})]),
  );
  face.append(layer);
}
// Multiple seats in one document must NOT share gradient/filter/title IDs.
function namespaceSvg(svg,prefix) {
  const ids=new Map();
  for(const node of svg.querySelectorAll('[id]')) { const old=node.id; const next=prefix+old; ids.set(old,next); node.id=next; }
  for(const node of [svg,...svg.querySelectorAll('*')]) {
    for(const attr of [...node.attributes]) {
      let value=attr.value.replace(/url\(#([^)]*)\)/g,(all,id)=>ids.has(id)?`url(#${ids.get(id)})`:all);
      if(attr.name==='aria-labelledby'||attr.name==='aria-describedby')value=value.split(/\s+/).map(id=>ids.get(id)||id).join(' ');
      if(value!==attr.value)node.setAttribute(attr.name,value);
    }
  }
}
/** Mount the approved geometry once; update only text, state and layout properties. */
export function mountCharacterV2(host, initial) {
  if (!host || host.nodeType !== 1) throw new TypeError('A real host element is required.');
  const doc=host.ownerDocument, win=doc.defaultView;
  if(!win)throw new Error('A browser window is required.');
  let props, destroyed=false, opened=false, inView=true;
  const id=`mxc-v2-${++sequence}-`;
  const root=element(doc,'div','mxc-v2'); root.dir='ltr';
  const stage=element(doc,'div','mxc-v2-stage');
  const station=element(doc,'div','station'); station.dataset.state='ready';station.dataset.motion='off';station.dataset.face='none';
  const svg=mountCharacter(station);namespaceSvg(svg,id);decorateFace(doc,svg,id);
  let flash=null, flashKey=null, flashTimer=0;
  const bubble=element(doc,'button','thought'); bubble.type='button';bubble.dataset.muxNoDrag='true';
  bubble.setAttribute('aria-controls',id+'output');bubble.setAttribute('aria-expanded','false');
  for(let i=0;i<3;i++){const dot=element(doc,'span');dot.setAttribute('aria-hidden','true');bubble.append(dot);}
  station.append(bubble);stage.append(station);
  const identity=element(doc,'div','mxc-v2-identity');
  const identityMain=element(doc,'div');const nameRow=element(doc,'div','mxc-v2-name-row');
  const name=element(doc,'h3','mxc-v2-name');const role=element(doc,'span','mxc-v2-role');
  const office=element(doc,'div','mxc-v2-office');const status=element(doc,'span','mxc-v2-status');
  const statusDot=element(doc,'i');statusDot.setAttribute('aria-hidden','true');const statusText=element(doc,'span');
  nameRow.append(name,role);identityMain.append(nameRow,office);status.append(statusDot,statusText);identity.append(identityMain,status);
  root.append(stage,identity);host.append(root);
  const popup=element(doc,'section','mxc-v2-popover');popup.id=id+'output';popup.hidden=true;
  popup.setAttribute('role','dialog');popup.setAttribute('aria-modal','false');popup.setAttribute('aria-labelledby',id+'output-title');
  popup.dataset.muxNoDrag='true';
  const popupHead=element(doc,'header','mxc-v2-output-head');const popupTitle=element(doc,'strong');popupTitle.id=id+'output-title';
  const popupKind=element(doc,'span','mxc-v2-output-kind','PUBLIC OUTPUT');
  const close=element(doc,'button','mxc-v2-output-close','×');close.type='button';close.setAttribute('aria-label','Close output');
  popupHead.append(popupTitle,popupKind,close);
  const terminal=element(doc,'pre','mxc-v2-terminal');terminal.tabIndex=0;
  const popupFoot=element(doc,'footer','mxc-v2-output-foot');const footLabel=element(doc,'span');
  const full=element(doc,'button','mxc-v2-output-full','Open full output');full.type='button';
  popupFoot.append(footLabel,full);popup.append(popupHead,terminal,popupFoot);
  const reduced=win.matchMedia('(prefers-reduced-motion: reduce)');
  // Per-seat desync: many companions in one office must not blink in unison.
  station.style.setProperty('--blink-delay',`${(-((sequence*1.37)%6.8)).toFixed(2)}s`);

  function applyMotion() {
    // Two motion tiers over the same gates: 'on' = full working animation,
    // 'idle' = subtle living presence (blink, gentle float) for powered
    // states that have no task in flight. Everything else stays still.
    const gate=props && props.active!==false && props.animate!==false && !reduced.matches && !doc.hidden && inView;
    const tier=!props?'off':props.state==='working'?'on'
      :(props.state==='standby'||props.state==='ready'||props.state==='waiting')?'idle':'off';
    station.dataset.motion=gate?tier:'off';
    // Stop all animation, including the white bubble, when this leaf is inactive.
    root.dataset.active=String(Boolean(gate&&tier==='on'));
  }
  // Face screen: a brief outcome glyph (✓ success, × failure, ♥ greeting)
  // wins over the resting face; '?' marks an approval the user must answer.
  // Glyphs are driven only by caller truth (feedback / attention props).
  function renderFace() {
    station.dataset.face=flash ?? (props.attention===true && props.state==='waiting' ? 'question' : 'none');
  }
  function applyFeedback() {
    const fb=props.feedback;
    if(!fb || typeof fb.key!=='string' || !FEEDBACK_KINDS.has(fb.kind) || fb.key===flashKey)return;
    flashKey=fb.key; flash=fb.kind; win.clearTimeout(flashTimer);
    flashTimer=win.setTimeout(()=>{flash=null;if(!destroyed)renderFace();},FEEDBACK_MS);
  }
  function renderOutput() {
    const lines=selectPublicLines(props.scope,props.outputRows);
    terminal.textContent=lines.length ? lines.join('\n') : (props.state==='working' ? 'Running — waiting for public output.' : 'No public output for this invocation.');
    terminal.scrollTop=terminal.scrollHeight;
    popupTitle.textContent=props.name+' / Output';
    footLabel.textContent=STATES[props.state].label+(lines.length?' · recorded output':'');
    full.hidden=typeof props.onOpenFullOutput!=='function' || !validScope(props.scope);
  }
  function positionOutput() {
    if(!opened || destroyed)return;
    const viewport=props.getViewport?.();
    const vr=viewport?.isConnected?viewport.getBoundingClientRect():{left:0,top:0,right:win.innerWidth,bottom:win.innerHeight};
    const left=Math.max(8,vr.left+8), top=Math.max(8,vr.top+8),right=Math.min(win.innerWidth-8,vr.right-8), bottom=Math.min(win.innerHeight-8,vr.bottom-8);
    const width=Math.max(100,Math.min(266,right-left));
    popup.style.width=width+'px';popup.style.maxHeight=Math.max(80,bottom-top)+'px';
    const br=bubble.getBoundingClientRect(),sr=stage.getBoundingClientRect();
    const height=Math.min(popup.getBoundingClientRect().height,bottom-top);
    let x,y;
    if(br.right+12+width<=right) {x=br.right+12;y=br.top-8;popup.dataset.placement='right';}
    else if(sr.left-12-width>=left) {x=sr.left-12-width;y=br.top-8;popup.dataset.placement='left';}
    else {x=(left+right-width)/2;y=bottom-height;popup.dataset.placement='bottom';}
    popup.style.left=Math.max(left,Math.min(x,right-width))+'px';
    popup.style.top=Math.max(top,Math.min(y,bottom-height))+'px';
  }
  function outside(event) {
    const target=event.target;
    if(opened && target && !popup.contains(target) && !bubble.contains(target))closeOutput(false);
  }
  function onKey(event) {
    if(event.key==='Escape' && opened){closeOutput(true);event.preventDefault();event.stopPropagation();}
  }
  function onWheel(event) {if(opened && !popup.contains(event.target))closeOutput(false);}
  function closeOutput(restoreFocus=false) {
    if(!opened)return;
    opened=false;popup.hidden=true;popup.remove();bubble.setAttribute('aria-expanded','false');
    doc.removeEventListener('pointerdown',outside,true);doc.removeEventListener('keydown',onKey,true);
    doc.removeEventListener('wheel',onWheel,true);win.removeEventListener('resize',positionOutput);
    doc.removeEventListener('scroll',positionOutput,true);
    if(restoreFocus && bubble.isConnected)bubble.focus();
  }
  function openOutput() {
    if(destroyed || opened)return;
    opened=true;renderOutput();
    const container=props.overlayRoot?.isConnected?props.overlayRoot:doc.body;
    container.append(popup);popup.hidden=false;bubble.setAttribute('aria-expanded','true');positionOutput();
    doc.addEventListener('pointerdown',outside,true);doc.addEventListener('keydown',onKey,true);
    doc.addEventListener('wheel',onWheel,{capture:true,passive:true});win.addEventListener('resize',positionOutput);
    doc.addEventListener('scroll',positionOutput,true);close.focus({preventScroll:true});
  }
  function onBubble(event){event.stopPropagation();opened?closeOutput(true):openOutput();}
  function stopPropagation(event){event.stopPropagation();}
  bubble.addEventListener('pointerdown',stopPropagation);bubble.addEventListener('click',onBubble);
  popup.addEventListener('pointerdown',stopPropagation);popup.addEventListener('click',stopPropagation);
  popup.addEventListener('wheel',stopPropagation,{passive:true});
  close.addEventListener('click',()=>closeOutput(true));
  full.addEventListener('click',()=>{if(validScope(props.scope))props.onOpenFullOutput?.({...props.scope});});
  function fit() {
    if(destroyed)return;
    const scale=stage.clientWidth/520;
    station.style.setProperty('--scale',String(scale));
    root.dataset.size=stage.clientWidth<320?'small':'normal';
    station.style.setProperty('--bubble-hit-pad',String(Math.max(0,(24/Math.max(scale,.01)-37)/2))+'px');
    positionOutput();
  }
  const resize=new win.ResizeObserver(fit);resize.observe(stage);
  const intersection=win.IntersectionObserver?new win.IntersectionObserver(entries=>{inView=entries[0]?.isIntersecting!==false;applyMotion();}):null;
  intersection?.observe(root);
  reduced.addEventListener('change',applyMotion);doc.addEventListener('visibilitychange',applyMotion);
  function update(next) {
    if(destroyed)throw new Error('Cannot update a destroyed character.');
    if(!next || typeof next.name!=='string' || typeof next.roleLabel!=='string' || !Object.hasOwn(STATES,next.state))throw new TypeError('Valid name, roleLabel and visual state are required.');
    const changed=props && (!sameScope(props.scope,next.scope) && (validScope(props.scope)||validScope(next.scope)));
    if(changed)closeOutput(false);
    props={...next,scope:next.scope?{...next.scope}:undefined,outputRows:next.outputRows || []};
    root.dataset.runtimeState=props.state;root.dataset.layout=props.layout||'station';
    root.style.setProperty('--status',STATES[props.state].color);
    station.dataset.state=STATES[props.state].skin;
    name.textContent=props.name;role.textContent=props.roleLabel;office.textContent=props.officeLabel||'';office.hidden=!props.officeLabel;
    statusText.textContent=STATES[props.state].label;
    svg.querySelector('title').textContent=props.name+' — MuxBot companion';
    bubble.setAttribute('aria-label','Open '+props.name+' public output');bubble.title=props.name+' / Output';
    if(props.active===false)closeOutput(false);
    applyFeedback();renderFace();renderOutput();applyMotion();fit();
  }
  function destroy() {
    if(destroyed)return;closeOutput(false);destroyed=true;win.clearTimeout(flashTimer);
    resize.disconnect();intersection?.disconnect();reduced.removeEventListener('change',applyMotion);doc.removeEventListener('visibilitychange',applyMotion);
    bubble.removeEventListener('pointerdown',stopPropagation);bubble.removeEventListener('click',onBubble);root.remove();popup.remove();
  }
  try{update(initial);}catch(error){destroy();throw error;}
  return Object.freeze({root,update,destroy,openOutput,closeOutput,repositionOutput:positionOutput});
}
