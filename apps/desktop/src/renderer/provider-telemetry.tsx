import * as React from 'react';
import {useEffect,useRef,useState} from 'react';
import {sameProviderScope,type ContextSnapshot,type PreloadApi,type ProviderConnection,type ProviderEvent,type ProviderId,type ProviderUsageBucket,type ProviderUsageSnapshot} from '@muse-code-desktop/shared-contracts';
import type { en } from './locales/en.js';
import {Meter} from './primitives.js';
import {ProviderMark} from './provider-brand.js';
import {useProviderVisibility} from './provider-visibility.js';
import {AnchoredMenu} from './composer.js';
export const providerNames:Record<ProviderId,string>={muse:'Meta Muse',codex:'OpenAI Codex',copilot:'GitHub Copilot',kimi:'Kimi Code',grok:'Grok Build'};
const scopeKey=(c:ProviderConnection|undefined):string=>c?JSON.stringify([c.providerId,c.connectionId,c.accountId,c.generation,c.runtimeId,c.state]):'';
/** Identity hydration for telemetry consumers; a delayed list cannot replace a newer event. */
export function useProviderConnection(api:()=>PreloadApi,id:ProviderId):ProviderConnection|undefined {
 const [connection,setConnection]=useState<ProviderConnection>();
 useEffect(()=>{let live=true,revision=0;setConnection(undefined);
  const off=api().onEvent('provider:event',raw=>{const e=raw as ProviderEvent;if(e.type==='connection'&&e.connection.providerId===id){revision++;if(live)setConnection(e.connection);}});
  const readRevision=revision;void api().providerList().then(rows=>{if(live&&readRevision===revision)setConnection(rows.find(r=>r.descriptor.id===id)?.connection);}).catch(()=>undefined);
  return()=>{live=false;off();};
 },[id]);
 return connection;
}
/** Each view reads/subscribes to the one main monitor; no renderer timer or quota arithmetic. */
export function useProviderQuota(api:()=>PreloadApi,c:ProviderConnection|undefined):{usage:ProviderUsageSnapshot|null;refresh:()=>Promise<void>;loading:boolean}{
  const [usage,setUsage]=useState<ProviderUsageSnapshot|null>(null),[loading,setLoading]=useState(false);
  const live=useRef(false),revision=useRef(0),current=useRef(c);current.current=c;
  const key=scopeKey(c);
  async function refresh():Promise<void>{
    const owner=current.current,rev=++revision.current;if(!owner||owner.state!=='connected')return;
    setLoading(true);
    try{const value=await api().providerUsage(owner.providerId);if(live.current&&rev===revision.current&&current.current?.state==='connected'&&sameProviderScope(value,current.current))setUsage(value);}
    catch{/* The monitor publishes honest stale/error snapshots. */}
    finally{if(live.current&&rev===revision.current)setLoading(false);}
  }
  useEffect(()=>{
    live.current=true;revision.current++;setUsage(null);
    const off=api().onEvent('provider:event',raw=>{const e=raw as ProviderEvent,owner=current.current;if(!owner)return;
      if(e.type==='usage'&&owner.state==='connected'&&sameProviderScope(e.usage,owner)){revision.current++;setLoading(false);setUsage(e.usage);}
      if(e.type==='connection'&&e.connection.providerId===owner.providerId&&(e.connection.state!=='connected'||!sameProviderScope(e.connection,owner))){revision.current++;setUsage(null);}
    });
    void refresh();return()=>{live.current=false;revision.current++;off();};
  },[key]);
  return {usage:usage&&c&&c.state==='connected'&&sameProviderScope(usage,c)?usage:null,refresh,loading};
}
export function ProfileQuota({api,connections,selected,rtl=false}:{api:()=>PreloadApi;connections:readonly ProviderConnection[];selected?:ProviderId;rtl?:boolean}):React.ReactElement{
  const connected=connections.filter(c=>c.state==='connected'),[choice,setChoice]=useState<ProviderId|undefined>();
  const id=selected??choice??(connected.length===1?connected[0].providerId:undefined),owner=connected.find(c=>c.providerId===id);
  const {usage}=useProviderQuota(api,owner);
  const shown=usage&&owner?compactBuckets(owner.providerId,usage):[],bucket=shown[0];
  const [open,setOpen]=useState(false),anchor=useRef<HTMLButtonElement>(null),suppressFocus=useRef(false);
  const close=():void=>{suppressFocus.current=true;setOpen(false);};
  const focus=():void=>{if(suppressFocus.current)suppressFocus.current=false;else setOpen(true);};
  const label=owner?`${providerNames[owner.providerId]} · ${bucket?.period??bucket?.scope??(rtl?'الحدود':'Allowance')}`:(rtl?'اختر مزوداً':'Choose provider');
  const value=bucket&&!bucket.unlimited&&usage?.state!=='error'&&usage?.state!=='unavailable'?bucket.remainingPercent??null:null;
  const status=bucket?.unlimited?(rtl?'غير محدود':'Unlimited'):value===null?'—':`${Math.round(value)}% ${rtl?'متبقٍ':'left'}`;
  const stale=usage?.state==='stale', exhausted=usage?.buckets.some(b=>!b.unlimited&&b.remainingPercent===0);
  return <div className="profile-quota">
    {!selected&&connected.length>1&&<select aria-label={rtl?'مزود الاستخدام':'Usage provider'} value={choice??''} onChange={e=>setChoice(e.target.value as ProviderId)}><option value="">{rtl?'اختر مزوداً':'Choose provider'}</option>{connected.map(c=><option key={c.providerId} value={c.providerId}>{providerNames[c.providerId]}</option>)}</select>}
    <button ref={anchor} className="profile-quota-trigger" data-trigger-key="profile-quota" onClick={()=>setOpen(!open)} onFocus={focus} onMouseEnter={()=>setOpen(true)} aria-expanded={open} aria-label={`${label}: ${status}${stale?' (stale)':''}`}>
      {shown.length?shown.map(b=><Meter key={b.id} label={`${owner?providerNames[owner.providerId]:''} · ${b.label}`} leading={owner?<ProviderMark id={owner.providerId} size={18}/>:undefined} trailing={b.unlimited?'Unlimited':b.remainingPercent===undefined?'Unknown':`${Math.round(b.remainingPercent)}% left`} value={b.unlimited?null:b.remainingPercent??null}/>):<Meter label={label} leading={owner?<ProviderMark id={owner.providerId} size={18}/>:undefined} trailing={status} value={value}/>}{stale&&<small>{rtl?'بيانات قديمة':'Stale'}</small>}{exhausted&&<small>{rtl?'أحد الحدود مستنفد':'An allowance is exhausted'}</small>}
    </button>
    {open&&<AnchoredMenu anchorEl={anchor.current} onClose={close} triggerKey="profile-quota" width={300} preferBelow={false} label={rtl?'حدود الحساب':'Account allowance'}>
      <strong>{label}</strong>{usage?<><p>{usage.state} · {usage.observedAt?'As of':'Received'} {new Date(usage.observedAt??usage.receivedAt??usage.fetchedAt).toLocaleString()}</p>{usage.buckets.map(b=><p key={b.id}>{b.label}: {b.unlimited?'Unlimited':b.remainingPercent===undefined?'Unknown':`${Math.round(b.remainingPercent)}% remaining`}{b.resetsAt?` · ${new Date(b.resetsAt).toLocaleString()}`:''}</p>)}<small>{usage.source}</small><p>{usage.detail}</p></>:<p>{rtl?'لا تتوفر قراءة موثوقة بعد.':'No verified allowance reading yet.'}</p>}
    </AnchoredMenu>}
  </div>;
}
/** Explicit mappings only. Unmapped windows are labelled as an account pool. */
export function compactBuckets(providerId: ProviderId, u: ProviderUsageSnapshot, activeModelId?: string): readonly ProviderUsageBucket[] {
  if (providerId === 'copilot') return u.buckets.filter(b => b.id === 'premium_interactions').slice(0, 1);
  let pool = [...u.buckets];
  if (providerId === 'codex') {
    const exact = activeModelId ? pool.filter(b => b.modelId === activeModelId) : [];
    pool = exact.length ? exact : pool.filter(b => b.modelId === undefined);
    // Multiple unassigned pools cannot be guessed from a model's name.
    if (new Set(pool.map(b => b.poolId ?? b.scope ?? 'account')).size > 1) return [];
  }
  return pool.sort((a, b) => (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity)).slice(0, 2);
}
export function compactBucket(providerId: ProviderId, u: ProviderUsageSnapshot, activeModelId?: string): ProviderUsageBucket | undefined {
  const pool = compactBuckets(providerId, u, activeModelId).filter(b => !b.unlimited);
  return pool.find(b => b.windowMinutes === 10080) ?? pool[0];
}
const COMPACT_BUCKET_NAME: Record<string, string> = { premium_interactions: 'Premium interactions' };
function AllowanceRow({api,c,t,rtl,modelId}:{api:()=>PreloadApi;c:ProviderConnection;t:typeof en;rtl:boolean;modelId?:string}):React.ReactElement{
  useProviderVisibility(api);
  const {usage}=useProviderQuota(api,c);
  const buckets=usage!==null?compactBuckets(c.providerId,usage,modelId):[];
  const stale=usage?.state==='stale';
  const unavailable=usage===null||usage.state==='unavailable'||usage.state==='error';
  const staleNote=stale?(rtl?'قديمة':t.usageStale):undefined;
  const observation=usage?.freshness==='last-observed'?(rtl?'آخر قياس مسجل':'Last observed'):usage?.freshness==='unknown'?(rtl?'وقت القياس غير معروف':'Measurement time unknown'):undefined;
  return <div>
    {(buckets.length?buckets:[undefined]).map((b,i)=>{
      const value=!unavailable&&!b?.unlimited?b?.remainingPercent??null:null;
      const name=b?(COMPACT_BUCKET_NAME[b.id]??`${b.modelId?'':'Account · '}${b.scope??''} · ${b.period??b.label}`):undefined;
      const trailing=unavailable?(rtl?'الاستخدام غير متاح':t.usageUnavailableCompact):b?.unlimited?(rtl?'غير محدود':t.usageUnlimited):value!==null?`${Math.round(value)}% ${rtl?'متبقٍ':t.usageRemaining}`:(rtl?'غير معروف':t.usageUnknown);
      return <Meter key={b?.id??i} label={`${providerNames[c.providerId]}${name?` · ${name}`:''}`} leading={i===0?<ProviderMark id={c.providerId} size={18}/>:undefined} trailing={trailing} value={value} statusNote={staleNote??observation}/>;
    })}
    {usage&&<details><summary>{rtl?'تفاصيل الحدود':'Allowance details'}</summary>
      <small>{usage.observedAt?`As of ${new Date(usage.observedAt).toLocaleString()}`:`Received ${new Date(usage.receivedAt??usage.fetchedAt).toLocaleString()}`}</small>
      {usage.buckets.map(b=><p key={b.id}>{b.label}: {b.unlimited?'Unlimited':b.remainingPercent===undefined?'Unknown':`${Math.round(b.remainingPercent)}% remaining`}{b.overQuota?` · ${b.measuredPercent}% used`:''}{b.resetsAt?` · resets ${new Date(b.resetsAt).toLocaleString()}`:''}{b.overageAllowed===true?' · Provider reports overage allowed; it may be billable.':b.usageAllowedWithExhaustedQuota===true?' · Provider reports usage allowed after this allowance is exhausted.':''}</p>)}
      <p>{usage.detail}</p><small>{usage.source}</small>
    </details>}
  </div>;
}
/** Compact allowance for the CURRENT provider only (beta.12.8 §1): the
 * profile menu is contextual — one row for the active conversation/draft
 * provider, never a multi-provider wall. Connections remains the surface
 * where multiple providers and detailed buckets appear together. */
export function ProfileAllowances({api,connection,modelId,t,rtl=false}:{api:()=>PreloadApi;connection:ProviderConnection|undefined;modelId?:string;t:typeof en;rtl?:boolean}):React.ReactElement|null{
  if(connection===undefined)return null;
  return <div className="profile-allowances" role="group" aria-label={t.allowancesTitle}>
    {connection.state!=='connected'
      ?<div className="meter" data-state="unknown"><div className="meter-head"><span className="meter-label"><ProviderMark id={connection.providerId} size={18}/>{providerNames[connection.providerId]}</span><span className="meter-trailing">{rtl?'غير متصل':t.diagNotConnected}</span></div></div>
      :<AllowanceRow key={connection.providerId+JSON.stringify([connection.connectionId,connection.accountId,connection.runtimeId,connection.generation])+':'+(modelId??'')} api={api} c={connection} t={t} rtl={rtl} modelId={modelId}/>}
  </div>;
}
export function compactTokens(n:number):string{return n>=1_000_000?`${Number((n/1_000_000).toFixed(2))}M`:n>=1000?`${Number((n/1000).toFixed(1))}k`:String(n);}
export function ContextIndicator({snapshot:s,rtl=false}:{snapshot:ContextSnapshot|null;rtl?:boolean}):React.ReactElement|null{
  const [open,setOpen]=useState(false),anchor=useRef<HTMLButtonElement>(null),suppressFocus=useRef(false);
  const close=():void=>{suppressFocus.current=true;setOpen(false);};
  const focus=():void=>{if(suppressFocus.current)suppressFocus.current=false;else setOpen(true);};
  if(!s||s.state==='unavailable'||s.state==='partial'||s.usedTokens===undefined||s.capacityTokens===undefined||!Number.isSafeInteger(s.usedTokens)||s.usedTokens<0||!Number.isSafeInteger(s.capacityTokens)||s.capacityTokens<=0)return null;
  const ratio=Math.max(0,Math.min(1,s.usedTokens/s.capacityTokens)),label=`${compactTokens(s.usedTokens)} / ${compactTokens(s.capacityTokens)}`;
  const detail=`${rtl?'السياق':'Context'}: ${s.usedTokens.toLocaleString()} / ${s.capacityTokens.toLocaleString()}`;
  return <span className="context-indicator" data-warning={ratio>=0.85}>
    <button ref={anchor} type="button" data-trigger-key="context-trigger" onClick={()=>setOpen(!open)} onMouseEnter={()=>setOpen(true)} onFocus={focus} aria-expanded={open} aria-label={detail}>
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><circle className="context-track" cx="10" cy="10" r="8"/><circle className="context-fill" cx="10" cy="10" r="8" pathLength="100" strokeDasharray={`${ratio*100} 100`} transform="rotate(-90 10 10)"/></svg><span className="context-count" dir="ltr">{label}</span>
    </button>
    {open&&<AnchoredMenu anchorEl={anchor.current} onClose={close} triggerKey="context-trigger" width={290} preferBelow={false} label={rtl?'السياق':'Context'}><strong>{rtl?'السياق':'Context'}</strong><p>{detail}</p><p>{rtl?'المساحة المتبقية':'Remaining space'}: {(s.capacityTokens-s.usedTokens).toLocaleString()}</p><p>{providerNames[s.providerId]} · {s.modelId}</p><p>{s.state==='stale'?'Stale · ':''}{new Date(s.observedAt).toLocaleString()}</p><small>{rtl?'آخر قياس من المزود؛ لا يشمل المسودة غير المرسلة.':'Latest provider measurement; excludes the unsent draft.'}</small></AnchoredMenu>}
  </span>;
}
export function ConversationContext({api,connection,sessionId,modelId,revision,rtl}:{api:()=>PreloadApi;connection?:ProviderConnection;sessionId?:string;modelId:string;revision:number;rtl:boolean}):React.ReactElement{
  const [snapshot,setSnapshot]=useState<ContextSnapshot|null>(null),key=scopeKey(connection);
  useEffect(()=>{let live=true,epoch=0;setSnapshot(null);if(!connection||!sessionId||connection.state!=='connected')return;
    const accept=(s:ContextSnapshot|null):boolean=>!!s&&s.sessionId===sessionId&&sameProviderScope(s,connection)&&s.modelId===modelId;
    const off=api().onEvent('provider:event',raw=>{const e=raw as ProviderEvent;if(e.type==='context'&&accept(e.context)){epoch++;setSnapshot(e.context);}else if(e.type==='connection'&&e.connection.providerId===connection.providerId&&(e.connection.state!=='connected'||!sameProviderScope(e.connection,connection))){epoch++;setSnapshot(null);}});
    const captured=epoch;void api().providerContext(connection.providerId,sessionId).then(s=>{if(live&&captured===epoch&&accept(s))setSnapshot(s);},()=>undefined);
    return()=>{live=false;epoch++;off();};
  },[key,sessionId,modelId,revision]);
  return <ContextIndicator snapshot={snapshot&&snapshot.sessionId===sessionId&&snapshot.modelId===modelId&&connection?.state==='connected'&&sameProviderScope(snapshot,connection)?snapshot:null} rtl={rtl}/>;
}
