import * as React from 'react';
import type { StudioReportFetchResult, StudioReportNotice } from '../../personal/notices.js';
import { RichResponse } from '../rich-response.js';
import { proseDirection } from '../bidi.js';

function stamp(value:string):string {
  const date=new Date(value);return Number.isNaN(date.getTime())?value:date.toLocaleString();
}

/** Host delivery metadata wraps an untrusted, safely rendered report excerpt. */
type DraftAcceptance = void | boolean | { ok: boolean };
interface ReportCardProps {
  notice:StudioReportNotice;botId:string;messageId:string;recipientName:string;
  onDiscuss?:(context:import('../../personal/notices.js').StudioReportContext)=>DraftAcceptance | Promise<DraftAcceptance>;
}
export function PersonalReportCard(props: ReportCardProps): JSX.Element {
  const n=props.notice;
  return <ReportCardContent key={JSON.stringify([props.botId,props.messageId,n.projectId,n.officeId,n.jobId,n.reportVersion,n.routeId])} {...props}/>;
}
function ReportCardContent({notice,botId,messageId,recipientName,onDiscuss}: ReportCardProps): JSX.Element {
  const api=typeof window==='undefined'?undefined:window.muxPersonal;
  const [busy,setBusy]=React.useState<'open'|'fetch'|null>(null),[error,setError]=React.useState<string|null>(null),[report,setReport]=React.useState<StudioReportFetchResult|null>(null);
  const live=React.useRef(true);React.useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  const pending=React.useRef(false);
  const [access,setAccess]=React.useState<'checking'|'available'|'unavailable'>('checking');
  const [feedback,setFeedback]=React.useState('');
  const [accessCheck,setAccessCheck]=React.useState(0);
  React.useEffect(()=>{
    let current=true;setAccess('checking');
    if(!api){setAccess('unavailable');return;}
    // Read-only host authorization check; this does not navigate or retrieve the body.
    void api.studioReportOpen({botId,messageId}).then(result=>{
      if(!current)return;
      const valid=result.ok && result.value.projectId===notice.projectId && result.value.officeId===notice.officeId && result.value.jobId===notice.jobId;
      setAccess(valid?'available':'unavailable');
      if(!valid)setError(result.ok?'The report destination changed.':result.error.message);
    },()=>{if(current){setAccess('unavailable');setError('Report access could not be checked.');}});
    return()=>{current=false;};
  },[api,botId,messageId,notice.projectId,notice.officeId,notice.jobId,accessCheck]);
  const fetch=async():Promise<void>=>{
    if(!api||pending.current||access!=='available')return;pending.current=true;setBusy('fetch');setError(null);setFeedback('Loading source…');
    try{
      const result=await api.studioReportFetch({botId,messageId});
      if(!live.current)return;
      if(!result.ok){setReport(null);setAccess('unavailable');setError(result.error.message);return;}
      if(result.value===null){setError('The source report is no longer available.');return;}
      const source=result.value;
      if(source.projectId!==notice.projectId||source.officeId!==notice.officeId||source.jobId!==notice.jobId||source.status!=='completed'){
        setError('The source report did not match this delivery.');return;
      }
      setReport(source);
    }catch{if(live.current)setError('Could not load the source report.');}
    finally{if(live.current){pending.current=false;setBusy(null);setFeedback('');}}
  };
  const open=async():Promise<void>=>{
    if(!api||pending.current||access!=='available')return;pending.current=true;setBusy('open');setError(null);setFeedback('Checking source destination…');
    try{
      const result=await api.studioReportOpen({botId,messageId});
      if(!live.current)return;
      if(!result.ok){setReport(null);setAccess('unavailable');setError(result.error.message);return;}
      const target=result.value;
      if(target.projectId!==notice.projectId||target.officeId!==notice.officeId||target.jobId!==notice.jobId){setError('Studio could not validate this report destination.');return;}
      window.dispatchEvent(new CustomEvent('muxcode:studio-report-open',{detail:target}));
    }catch{if(live.current)setError('Could not open this report in Studio.');}
    finally{if(live.current){pending.current=false;setBusy(null);setFeedback('');}}
  };
  const discuss=async()=>{
    if(!api||pending.current||!onDiscuss||access!=='available')return;pending.current=true;setBusy('fetch');setError(null);setFeedback('Checking report context…');
    try{
      const result=await api.studioReportContext({botId,messageId});if(!live.current)return;
      if(!result.ok){setReport(null);setAccess('unavailable');setError(result.error.message);setFeedback('');return;}
      const ref=result.value.ref;
      if(ref.messageId!==messageId||ref.projectId!==notice.projectId||ref.officeId!==notice.officeId||ref.jobId!==notice.jobId||ref.reportVersion!==notice.reportVersion||ref.routeId!==notice.routeId){setError('The report context changed. Select the current delivery.');setFeedback('');return;}
      setFeedback('Preparing a draft…');
      const accepted=await onDiscuss(result.value);
      if(!live.current)return;
      if(accepted===false || (accepted && typeof accepted==='object' && !accepted.ok)){setError('The composer did not accept this report context.');setFeedback('');return;}
      setFeedback('Draft prepared with this report for the next message only. Review the composer before sending.');
    }
    catch{if(live.current){setError('Report discussion is unavailable.');setFeedback('');}}finally{if(live.current){pending.current=false;setBusy(null);}}
  };
  const disabled=!api||busy!==null||access!=='available';
  return <section className="mxw1 pm-system pm-studio-report-card" dir="auto" aria-label="Studio report delivery">
    <div className="mxw1-head" dir={proseDirection(notice.title)}><strong>{notice.title}</strong> <span className="pm-tag muted" dir="ltr">Completed · delivered to <bdi>{recipientName}</bdi></span></div>
    <p><bdi>{notice.projectName}</bdi> · <bdi>{notice.officeName}</bdi> · <bdi>{stamp(notice.sentAt)}</bdi></p>
    {notice.summary.includes('<')&&notice.summary.includes('>')?<p style={{whiteSpace:'pre-wrap'}}>{notice.summary}</p>:<RichResponse text={notice.summary} messageId={messageId+':notice'} streaming={false} allowGenerativeUi={false}/>}
    <p className="muted small">Execution: completed. Source: accepted output, claims unverified. Delivery: delivered. Preview may be limited to 1,200 characters; Trading journal verification is separate in Studio.</p>
    <div className="pm-msg-meta"><button type="button" className="btn" disabled={disabled} onClick={()=>void open()}>Open original</button>{onDiscuss&&<button type="button" className="btn" disabled={disabled} onClick={()=>void discuss()}>Discuss this report</button>}</div>
    {access==='checking'&&<p role="status">Checking current report access…</p>}
    {access==='unavailable'&&<p role="status">Report actions unavailable under the current access. <button type="button" className="btn" disabled={!api} onClick={()=>{setError(null);setAccessCheck(n=>n+1);}}>Check access again</button></p>}
    <details><summary>Report source and actions</summary>
      <div className="pm-msg-meta"><button type="button" className="btn" disabled={disabled} onClick={()=>void fetch()}>{busy==='fetch'?'Loading source…':'Show source report'}</button><button type="button" className="btn" disabled={disabled} onClick={()=>void open()}>{busy==='open'?'Opening…':'Open in Studio'}</button></div>
      {report&&<div className="pm-studio-report-source" aria-label="Source report"><p>{report.projectName} · {report.officeName} · source completed {stamp(report.sourceAt)}</p><RichResponse text={report.summary} messageId={messageId+':source'} streaming={false} allowGenerativeUi={false}/><p>Provenance steps: {report.provenance.stepIds.length?report.provenance.stepIds.join(', '):'Not recorded'}</p></div>}
      <p className="muted small">Source steps: {notice.provenance.stepIds.length?notice.provenance.stepIds.length:'Not recorded'}</p>
    </details>
    {error&&<p role="alert">{error}</p>}
    {feedback&&<p role="status">{feedback}</p>}
  </section>;
}
