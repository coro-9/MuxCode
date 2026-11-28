import * as React from 'react';
import type { StudioReportRouteView } from '../../personal/notices.js';

/** Saved report destination for one Studio office. The host returns only
 * active, eligible Personal bots and revalidates every route mutation. */
export function ReportRecipient({projectId,officeId}: {projectId:string;officeId:string}): JSX.Element {
  const api=typeof window==='undefined'?undefined:window.muxPersonal;
  const [view,setView]=React.useState<StudioReportRouteView|null>(null);
  const [loading,setLoading]=React.useState(true),[saving,setSaving]=React.useState(false),[error,setError]=React.useState<string|null>(null);
  const [pendingRoute,setPendingRoute]=React.useState<{botId:string|null}|null>(null);
  const active=React.useRef(true),epoch=React.useRef(0),inFlight=React.useRef(false),queued=React.useRef(false),timer=React.useRef<ReturnType<typeof setTimeout>|null>(null);
  const refreshRef=React.useRef<()=>void>(()=>{});
  const refresh=React.useCallback(()=>{
    if(!api){setLoading(false);setError('Personal MuxBots are unavailable.');return;}
    if(inFlight.current){queued.current=true;return;}
    inFlight.current=true;
    const requestEpoch=epoch.current;
    void api.studioRouteView({projectId,officeId}).then(r=>{
      if(!active.current||requestEpoch!==epoch.current)return;
      if(r.ok){setView(r.value);setError(null);}else setError(r.error.message);
    }).catch(()=>{if(active.current&&requestEpoch===epoch.current)setError('Could not load the saved report destination.');}).finally(()=>{
      inFlight.current=false;
      if(active.current){if(requestEpoch===epoch.current)setLoading(false);if(queued.current){queued.current=false;timer.current=setTimeout(()=>refreshRef.current(),80);}}
    });
  },[api,projectId,officeId]);
  refreshRef.current=refresh;
  React.useEffect(()=>{
    active.current=true;epoch.current++;setView(null);setError(null);setLoading(true);setSaving(false);setPendingRoute(null);refresh();
    const off=api?.onEvent(event=>{
      if(event.type==='list'||event.type==='bot'){
        if(timer.current!==null)clearTimeout(timer.current);
        timer.current=setTimeout(refresh,80);
      }
    });
    return ()=>{active.current=false;if(timer.current!==null)clearTimeout(timer.current);off?.();};
  },[api,refresh]);
  const change=async(botId:string|null):Promise<void>=>{
    if(!api||saving)return;
    const requestEpoch=epoch.current;setSaving(true);setPendingRoute({botId});setError(null);
    try{
      const r=await api.studioRoute({projectId,officeId,botId});
      if(!active.current||requestEpoch!==epoch.current)return;
      if(r.ok)setView(r.value);else setError(r.error.message);
    }catch{if(active.current&&requestEpoch===epoch.current)setError('Could not save the report destination.');}
    finally{if(active.current&&requestEpoch===epoch.current){setSaving(false);setPendingRoute(null);}}
  };
  const selectedRoute=pendingRoute!==null?(pendingRoute.botId??''):(view?.route?.botId??'');
  const routeUnavailable=Boolean(view?.route&&!view.route.eligible);
  return <section className="mb-report-recipient" aria-label="Personal report delivery">
    <label className="mb-field">
      <span className="mb-field-label">Report to Personal bot</span>
      <select className="mb-select" aria-label="Report to Personal bot" value={selectedRoute} disabled={loading||saving||!api} onChange={e=>void change(e.target.value||null)}>
        <option value="">None — keep reports in Studio</option>
        {routeUnavailable&&view?.route&&<option value={view.route.botId} disabled>{view.route.botName??'Personal bot'} — unavailable</option>}
        {(view?.recipients??[]).map(r=><option value={r.botId} key={r.botId}>{r.name}</option>)}
      </select>
    </label>
    <p className="muted small" role={error?'alert':'status'}>{error??(loading?'Loading saved destination…':saving?'Saving destination…':routeUnavailable?'The saved recipient is unavailable. Choose an active bot or None.':view?.route?.lastDeliveredAt?`New completed reports go to ${view.route.botName??'the selected Personal bot'} · last delivered ${new Date(view.route.lastDeliveredAt).toLocaleString()}.` :view?.route?`Destination saved for ${view.route.botName??'the selected Personal bot'} · no report delivered yet.`:'No Personal delivery is configured.')}</p>
  </section>;
}
