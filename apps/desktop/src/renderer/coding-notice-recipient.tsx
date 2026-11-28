import {en} from './locales/en.js';
import {ar} from './locales/ar.js';
import * as React from 'react';
import type { CodingRouteView } from '../personal/notices.js';

/** Explicit, conversation-scoped consent for Coding completion and pending-approval notices. */
export function CodingNoticeRecipient({conversationId,rtl=false}:{conversationId:string;rtl?:boolean}):JSX.Element {
  const t=rtl?ar:en;
  const api=typeof window==='undefined'?undefined:window.muxPersonal;
  const [view,setView]=React.useState<CodingRouteView|null>(null);
  const [loading,setLoading]=React.useState(true),[saving,setSaving]=React.useState(false),[error,setError]=React.useState<string|null>(null);
  const [pending,setPending]=React.useState<string|null|undefined>(undefined);
  const active=React.useRef(true),epoch=React.useRef(0),inFlight=React.useRef(false),queued=React.useRef(false),timer=React.useRef<ReturnType<typeof setTimeout>|null>(null);
  const refreshRef=React.useRef<()=>void>(()=>{});
  const refresh=React.useCallback(()=>{
    if(!api){setLoading(false);setError('Personal bots are unavailable.');return;}
    if(inFlight.current){queued.current=true;return;}
    inFlight.current=true;const requestEpoch=epoch.current;
    void api.codingRouteView({conversationId}).then(r=>{
      if(!active.current||requestEpoch!==epoch.current)return;
      if(r.ok){setView(r.value);setError(null);}else setError(r.error.message);
    }).catch(()=>{if(active.current&&requestEpoch===epoch.current)setError('Could not load the saved notification destination.');}).finally(()=>{
      inFlight.current=false;if(active.current){if(requestEpoch===epoch.current)setLoading(false);if(queued.current){queued.current=false;timer.current=setTimeout(()=>refreshRef.current(),80);}}
    });
  },[api,conversationId]);
  refreshRef.current=refresh;
  React.useEffect(()=>{
    active.current=true;epoch.current++;setView(null);setError(null);setLoading(true);setSaving(false);setPending(undefined);refresh();
    const off=api?.onEvent(event=>{if(event.type==='list'||event.type==='bot'){if(timer.current!==null)clearTimeout(timer.current);timer.current=setTimeout(refresh,80);}});
    return ()=>{active.current=false;epoch.current++;if(timer.current!==null)clearTimeout(timer.current);off?.();};
  },[api,conversationId,refresh]);
  const change=async(botId:string|null):Promise<void>=>{
    if(!api||saving)return;const requestEpoch=epoch.current;setSaving(true);setPending(botId);setError(null);
    try{const r=await api.codingRoute({conversationId,botId});if(!active.current||requestEpoch!==epoch.current)return;if(r.ok)setView(r.value);else setError(r.error.message);}
    catch{if(active.current&&requestEpoch===epoch.current)setError('Could not save the notification destination.');}
    finally{if(active.current&&requestEpoch===epoch.current){setSaving(false);setPending(undefined);}}
  };
  const selected=pending!==undefined?(pending??''):(view?.route?.botId??'');
  const unavailable=Boolean(view?.route&&!view.route.eligible);
  return <section aria-label="Coding Personal notifications" style={{display:'inline-flex',alignItems:'center',gap:6}}>
    <label className="muted small">{t.notifyPersonalBot}
      <select aria-label={t.notifyPersonalBot} title={t.notifyPersonalHelp} value={selected} disabled={!api||loading||saving} onChange={e=>void change(e.target.value||null)} style={{marginInlineStart:6,maxWidth:160}}>
        <option value="">{t.notificationDestinationNone}</option>
        {unavailable&&view?.route&&<option value={view.route.botId} disabled>{view.route.botName??'Personal bot'} — unavailable</option>}
        {(view?.recipients??[]).filter(r=>r.eligible).map(r=><option key={r.botId} value={r.botId}>{r.name}</option>)}
      </select>
    </label>
    {error&&<span className="small" role="alert">{error}</span>}
  </section>;
}
