import * as React from 'react';
import type { CodingNotice } from '../../personal/notices.js';

function stamp(value:string):string {const d=new Date(value);return Number.isNaN(d.getTime())?value:d.toLocaleString();}

/** Trusted host-authored Coding notice. Opening is revalidated by the host;
 * this card never exposes approval controls or starts model inference. */
export function CodingNoticeCard({notice,botId,messageId}:{notice:CodingNotice;botId:string;messageId:string}):JSX.Element {
  const api=typeof window==='undefined'?undefined:window.muxPersonal;
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState<string|null>(null);
  const live=React.useRef(true);React.useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  const open=async():Promise<void>=>{
    if(!api||busy)return;setBusy(true);setError(null);
    try{
      const result=await api.codingNoticeOpen({botId,messageId});if(!live.current)return;
      if(!result.ok){setError(result.error.message);return;}
      const target=result.value;
      if(target.conversationId!==notice.conversationId||target.projectId!==notice.projectId){setError('Coding could not validate this destination.');return;}
      window.dispatchEvent(new CustomEvent('muxcode:coding-notice-open',{detail:target}));
    }catch{if(live.current)setError('Could not open the Coding conversation.');}
    finally{if(live.current)setBusy(false);}
  };
  const approval=notice.kind==='coding-approval';
  const status=approval?notice.status:'completed';
  return <section className="pm-system pm-coding-notice-card" aria-label={approval?'Coding approval notice':'Coding completion notice'} dir="auto" style={{textAlign:'start',margin:'8px auto',padding:'12px',maxWidth:'78ch',border:'1px solid var(--border)',borderRadius:10,background:'var(--surface-alt, var(--surface))'}}>
    <div><strong>{approval?(status==='pending'?'Coding run needs approval':'Coding approval'):'Coding run completed'}</strong> <span className="pm-tag muted">{status==='pending'?'Pending approval':status==='resolved'?'Approval resolved':status==='expired'?'Approval expired':'Completed'}</span></div>
    <p><bdi>{notice.projectName}</bdi> · {stamp(notice.sentAt)}</p>
    <p>{notice.summary}</p>
    {approval&&status!=='pending'&&<p className="muted small">This approval is no longer pending. Review its current state in Coding.</p>}
    <button type="button" className="btn" disabled={!api||busy} onClick={()=>void open()}>{busy?'Opening…':'Open in Coding'}</button>
    {error&&<p role="alert">{error}</p>}
  </section>;
}
