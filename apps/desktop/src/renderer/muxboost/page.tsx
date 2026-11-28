import * as React from 'react';
import {useEffect,useState} from 'react';
import {Button,Dialog} from '../primitives.js';
import type {MuxBoostApi,Snapshot,ModelId,ModelStatus} from '../../muxboost/contracts.js';
import {muxBoostEnglish} from './strings.js';
import {JevSettings} from './jev-settings.js';
type Copy = typeof muxBoostEnglish;

export function useMuxBoost(bridge?:MuxBoostApi) {
  const api=bridge??(typeof window==='undefined'?undefined:window.muxBoost);
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[error,setError]=useState('');
  useEffect(()=>{if(!api)return;let closed=false;let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{try{const s=await api.snapshot();if(!closed)setSnapshot(s);}catch(e){if(!closed)setError(String(e));}if(!closed)timer=setTimeout(()=>void poll(),750);};void poll();
    return()=>{closed=true;clearTimeout(timer);};
  },[api]);
  const action=async(fn:()=>Promise<unknown>)=>{setError('');try{await fn();if(api)setSnapshot(await api.snapshot());}catch(e){setError(e instanceof Error?e.message:String(e));}};
  return {api,snapshot,error,action};
}
export function Toggle({label,value,onChange,disabled=false,text}:{text?:string;label:string;value:boolean;onChange:(v:boolean)=>void;disabled?:boolean}) {
  return <label className="mb-toggle"><span>{text??label}</span><input type="checkbox" role="switch" aria-label={label} checked={value} disabled={disabled} onChange={e=>onChange(e.target.checked)}/></label>;
}
export function AdaptiveSavingsRow({eco,onChange,t=muxBoostEnglish}:{eco:Snapshot['preferences']['eco'];onChange:(v:boolean)=>void;t?:Copy}) {
  return <div className="mb-setting-row"><div><strong>{t.adaptive} <span className="mb-badge">{t.experimental}</span></strong><small>{t.adaptiveHelp}{eco.adaptiveSavings===true?' '+t.decisionProvider:''}{eco.enabled?'':' '+t.requiresEco}</small></div><div className="mb-controls"><Toggle label={t.adaptive} value={eco.adaptiveSavings===true} disabled={!eco.enabled} onChange={onChange}/></div></div>;
}
function Compute({label,gpu,onChange,t}:{label:string;gpu:boolean;onChange:(gpu:boolean)=>void;t:Copy}) {
  return <label className="mb-compute"><span>{t.compute}</span><select aria-label={label+' · '+t.compute} value={gpu?'gpu':'cpu'} onChange={e=>onChange(e.target.value==='gpu')}><option value="cpu">CPU</option><option value="gpu">GPU</option></select></label>;
}
export function modelStatusText(model:ModelStatus,t:Copy):string {
  return {READY:t.installed,NOT_INSTALLED:t.notInstalled,DOWNLOADING:t.downloading,VERIFYING:t.verifying,FAILED:t.failed,CANCELLED:t.cancelled,UPDATE_AVAILABLE:t.updateAvailable}[model.state];
}
export function MuxBoostPage({bridge,t=muxBoostEnglish}:{projects:readonly {id:string;label:string}[];bridge?:MuxBoostApi;t?:Copy}) {
  const {api,snapshot:s,error,action}=useMuxBoost(bridge);
  if(!api)return <p>{t.unavailable}</p>;
  if(!s)return <p role="status">{t.checking}</p>;
  return <MuxBoostSettings api={api} snapshot={s} error={error} action={action} t={t}/>;
}
export function MuxBoostSettings({api,snapshot:s,error,action,t}:{api:MuxBoostApi;snapshot:Snapshot;error:string;action:(fn:()=>Promise<unknown>)=>Promise<void>;t:Copy}) {
  const [manage,setManage]=useState(false),[remove,setRemove]=useState<ModelId|null>(null);
  const local=s.preferences.localChat??{high:{gpu:false},ecoReviewer:{enabled:false,gpu:false}};
  const enabled=s.entitlement.entitled;
  const runtime=s.runtimeControl??{desired:s.preferences.master?'ON' as const:'OFF' as const,state:s.models.high.runtime==='Running'?'READY' as const:s.models.high.runtime==='Loading'?'STARTING' as const:s.models.high.runtime==='Error'?'ERROR' as const:'OFF' as const,model:'high' as const,error:s.models.high.error};
  const runtimeText={OFF:t.runtimeOff,STARTING:t.runtimeStarting,READY:t.runtimeReady,STOPPING:t.runtimeStopping,ERROR:t.runtimeError}[runtime.state];
  return <div className="mb mb-settings">
    <div className="mb-top"><div>{s.entitlement.source==='review'&&<span className="mb-badge">{t.reviewBuild}</span>}</div><Toggle text={t.enabled} label="MuxBoost" value={s.preferences.master} disabled={!enabled} onChange={master=>void action(()=>api.configure({master}))}/></div>
    <section className="mb-card" aria-label={t.runtime} role="status" aria-live="polite"><strong>{t.runtime} · {runtimeText}</strong><p className="muted">{runtime.model==='high'?'MU-1':'Eco'}{runtime.backend?` · ${runtime.backend}`:''}{runtime.state==='OFF'&&runtime.desired==='ON'?' · '+t.nextRequest:''}</p>{runtime.error&&<p className="mb-error">{runtime.error}</p>}</section>
    {error&&<p className="mb-error" role="alert">{error}</p>}
    {!enabled&&<p className="muted">{t.unavailable}</p>}
    <section className="mb-card" aria-label={t.assistance}><h3>{t.assistance}</h3><p className="muted">{t.assistanceHelp}</p><p className="muted">{t.noGuarantee}</p><div className="mb-setting-row"><div><strong>{t.prepare}</strong><small>{t.prepareHelp}</small></div><Toggle text={t.enabled} label={t.prepare} value={s.preferences.assist?.enabled??false} onChange={enabled=>void action(()=>api.configure({assist:{enabled,mode:s.preferences.assist?.mode??'balanced'}}))}/></div>
      <p className="muted">{t.helperHelp}</p>
      {(['eco','high']as const).map(id=><div className="mb-setting-row" key={id}><strong>{id==='eco'?t.ecoHelper:t.highHelper}</strong><div className="mb-controls"><Toggle label={id==='eco'?t.ecoHelper:t.highHelper} value={s.preferences[id].enabled} onChange={enabled=>void action(()=>api.configure({[id]:{...s.preferences[id],enabled}}))}/><Compute t={t} label={id==='eco'?t.ecoHelper:t.highHelper} gpu={s.preferences[id].gpu} onChange={gpu=>void action(()=>api.configure({[id]:{...s.preferences[id],gpu}}))}/></div></div>)}
      <AdaptiveSavingsRow t={t} eco={s.preferences.eco} onChange={v=>void action(()=>api.configure({eco:{...s.preferences.eco,adaptiveSavings:v}}))}/>
    </section>
    <section className="mb-card" aria-label="MU-1"><div><h3>{t.picker}</h3><p className="muted">{t.localHelp}</p></div>
      <div className="mb-setting-row"><div><strong>MU-1</strong><small>{modelStatusText(s.models.high,t)}</small>{s.models.high.error&&<p className="mb-error">{s.models.high.error}</p>}</div><Compute t={t} label="MU-1" gpu={local.high.gpu} onChange={gpu=>void action(()=>api.configure({localChat:{...local,high:{gpu}}}))}/></div>
      <div className="mb-setting-row"><div><strong>{t.reviewer} <span className="mb-badge" title={t.reviewerHint}>{t.experimental}</span></strong><small>{t.reviewerHelp}</small></div><div className="mb-controls"><Toggle label={t.reviewer} value={local.ecoReviewer.enabled} onChange={enabled=>void action(()=>api.configure({localChat:{...local,ecoReviewer:{...local.ecoReviewer,enabled}}}))}/><Compute t={t} label={t.reviewer} gpu={local.ecoReviewer.gpu} onChange={gpu=>void action(()=>api.configure({localChat:{...local,ecoReviewer:{...local.ecoReviewer,gpu}}}))}/></div></div>
    </section>
    <JevSettings/>
    <Button onClick={()=>setManage(!manage)} aria-expanded={manage}>{t.manage} <span aria-hidden="true">{manage?'⌃':'›'}</span></Button>
    {manage&&<section className="mb-card" aria-label={t.manage}>{(['eco','high']as const).map(id=>{const m=s.models[id],pending=['DOWNLOADING','VERIFYING'].includes(m.state);return <div key={id} className="mb-setting-row"><div><strong>{id==='eco'?'Eco':'MU-1'}</strong><small>{modelStatusText(m,t)} · {(m.totalBytes/1e9).toFixed(2)} GB{id==='high'?' · MiniCPM5-2B · Q8_0':''}</small>{m.error&&<p className="mb-error">{m.error}</p>}{pending&&<progress aria-label={(id==='eco'?'Eco':'MU-1')+' · '+t.download} value={m.bytes} max={m.totalBytes}/>}</div><Button disabled={s.busy} onClick={()=>m.state==='READY'?setRemove(id):void action(()=>pending?api.cancelDownload(id):api.download(id))}>{m.state==='READY'?t.remove:pending?t.cancel:t.download}</Button></div>;})}</section>}
    {remove&&<Dialog title={t.removeTitle.replace('{model}',remove==='eco'?'Eco':'MU-1')} triggerKey="muxboost-confirm" onCancel={()=>setRemove(null)}><p>{t.removeHelp}</p><div className="row"><Button onClick={()=>setRemove(null)}>{t.cancel}</Button><Button onClick={()=>{const id=remove;setRemove(null);void action(()=>api.remove(id));}}>{t.removeModel}</Button></div></Dialog>}
  </div>;
}
