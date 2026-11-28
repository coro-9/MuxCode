import * as React from 'react';
import {receiptSources, type MuxBotDetail, type MuxBotInvocation, type MuxBotJob} from '../../muxbot/contracts.js';
import type {MuxBotState} from './state.js';
import {finalResults,resultSource,receiptOutcome,resultPresentationText} from '../../shared/studio-results.js';
import {CopyContent,RichResponse} from '../rich-response.js';
import {UsagePanel} from './history.js';
import {
  BUILT_IN_TRADING_UNAVAILABLE_LABEL,
  isBuiltInTradingProject,
} from '../../shared/built-in-trading-policy.js';

export function ResultsPanel(props:React.ComponentProps<typeof ResultsPanelContent>) {
  return <ResultsPanelContent key={JSON.stringify([props.detail.project.id,props.readOnly??false])} {...props}/>;
}

function ResultsPanelContent({state,detail,focusInvocationId,initialJobId,readOnly=false}:{state:MuxBotState;detail:MuxBotDetail;focusInvocationId?:string|null;initialJobId?:string|null;readOnly?:boolean}) {
  const [run,setRun]=React.useState(initialJobId??'');
  const [office,setOffice]=React.useState('');
  const [acceptedOnly,setAcceptedOnly]=React.useState(false);
  const root=React.useRef<HTMLDivElement>(null);
  const pendingFocus=React.useRef<string|null>(null);
  const [refresh,setRefresh]=React.useState(0);
  const isQuarantinedTrading = isBuiltInTradingProject(detail.project);
  React.useEffect(()=>{setRun(initialJobId??'');setOffice('');},[detail.project.id,initialJobId]);
  React.useEffect(()=>{
    pendingFocus.current=focusInvocationId??null;
    if(!focusInvocationId)return;
    setRun('');setOffice('');setAcceptedOnly(false);
  },[focusInvocationId]);
  React.useEffect(()=>{
    if(!pendingFocus.current||run||office||acceptedOnly||isQuarantinedTrading)return;
    const card=Array.from(root.current?.querySelectorAll<HTMLDetailsElement>('[data-inv-id]')??[]).find(e=>e.dataset.invId===focusInvocationId);
    if(card){card.open=true;card.scrollIntoView({block:'center'});card.focus();pendingFocus.current=null;}
  },[focusInvocationId,detail,run,office,acceptedOnly,isQuarantinedTrading]);
  const groups = isQuarantinedTrading
    ? []
    : detail.jobs.filter(j=>!run||j.id===run).map(job=>({job,invs:detail.invocations.filter(i=>i.jobId===job.id&&(!office||job.route.some(s=>s.invocationId===i.id&&s.officeId===office))&&(!acceptedOnly||resultSource(job,i)==='accepted'))}));
  const openOriginal=(id:string)=>{
    const card=Array.from(root.current?.querySelectorAll<HTMLDetailsElement>('[data-inv-id]')??[]).find(e=>e.dataset.invId===id);
    if(card){card.open=true;card.scrollIntoView({block:'nearest'});card.focus();}
  };
  return <div ref={root} className="mxw1 mb-panel-list mb-results" aria-label="Results">
    <header><h2>Results</h2><p className="muted small">Reports and original evidence for this Studio. A Personal recipient is optional. Accepted output records execution; it does not certify every model claim.</p></header>
    {isQuarantinedTrading ? <p role="status" className="muted small">{BUILT_IN_TRADING_UNAVAILABLE_LABEL}</p> : (
      <div className="mb-results-filters">
        <label>Run<select className="mb-select" value={run} onChange={e=>setRun(e.target.value)}><option value="">All retained runs</option>{detail.jobs.map(j=><option key={j.id} value={j.id}>{j.objective.slice(0,72)} - {j.state}</option>)}</select></label>
        <label>Office<select className="mb-select" value={office} onChange={e=>setOffice(e.target.value)}><option value="">All offices</option>{detail.offices.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
        <label><input type="checkbox" checked={acceptedOnly} onChange={e=>setAcceptedOnly(e.target.checked)}/> Accepted outputs only</label>
        {!readOnly&&<button type="button" className="btn" onClick={()=>setRefresh(n=>n+1)}>Refresh status</button>}
      </div>
    )}
    {readOnly&&<p role="note">Historical replay - output and evidence are limited to the recorded cursor. No live report fetch.</p>}
    {!groups.length&&<p className="mb-panel-empty muted">No retained runs match these filters. Results will appear here without configuring Personal delivery.</p>}
    {groups.map(({job,invs})=>{
      const finals=isQuarantinedTrading?[]:finalResults(job,invs,office||undefined);
      return <section key={job.id} className="mb-out-group mxw1-result-grid">
        <div className="mxw1-result-content">
        <div className="mb-out-group-head"><span className={'mb-state mb-state-'+job.state}>{job.state}</span><strong dir="auto">{job.objective}</strong></div>
        {finals.map(inv=><article className="mb-result-final" key={inv.id}><h3>{inv.stage==='summarize'?'Manager final result':inv.stage==='aggregate'?'Office aggregate':'Completed work (no Manager summary)'}</h3><p className="muted small">Execution: {inv.status} · Evidence: {resultSource(job,inv)} · Claims unverified</p><RichResponse text={resultPresentationText(job,inv)||'Accepted record has no readable final payload.'} messageId={inv.id+':result'} streaming={false} sources={receiptSources(invs).map((s,idx)=>({id:`${idx+1}`,url:s.url,...(s.title?{title:s.title}:{})}))} allowGenerativeUi={false}/>{job.results[inv.stepId]?.limitations&&<p>Limitations: {job.results[inv.stepId].limitations}</p>}<button type="button" className="btn" onClick={()=>openOriginal(inv.id)}>View original output and evidence</button></article>)}
        {finals.some(inv=>inv.stage==='summarize')&&<details><summary>Delegated work and unresolved steps</summary><table><thead><tr><th>Stage</th><th>Office</th><th>Recorded state</th></tr></thead><tbody>{job.route.map(step=><tr key={step.stepId}><td>{step.stage}</td><td>{detail.offices.find(o=>o.id===step.officeId)?.name??step.officeId??'Unassigned'}</td><td>{step.status}</td></tr>)}</tbody></table></details>}
        {!invs.length?<p className="muted">No output matches the selected office/source filter.</p>:null}
        {!finals.length&&detail.project.templateId!=='trading'&&<p className="muted small">No accepted final result for this selection. Inspect recorded work below.</p>}
        {invs.map(inv=><ResultCard key={inv.id} inv={inv} job={job} delta={readOnly?'':state.deltas[inv.id]??''} botName={detail.bots.find(b=>b.id===inv.botId)?.name??inv.botId}/>)}
        </div>
        <aside className="mxw1-result-context" aria-label="Run context">
          <section className="mxw1-card"><h3>Run details</h3><dl className="mxw1-context-list"><dt>Studio</dt><dd dir="auto">{detail.project.name}</dd><dt>Office</dt><dd dir="auto">{detail.offices.find(o=>o.id===office)?.name??'All offices'}</dd><dt>Run</dt><dd><bdi dir="ltr">{job.id}</bdi></dd><dt>Execution</dt><dd>{job.state}</dd><dt>Created</dt><dd>{new Date(job.createdAt).toLocaleString()}</dd></dl><DeliveryState key={JSON.stringify([refresh,detail.project.id,job.id,office])} projectId={detail.project.id} jobId={job.id} officeId={office} readOnly={readOnly}/></section>
          <section className="mxw1-card">{readOnly?<p className="muted small">Usage is not projected in replay. Live records are not queried.</p>:<UsagePanel key={JSON.stringify([detail.project.id,job.id])} state={state} detail={detail} fixedJobId={job.id} compact/>}</section>
        </aside>
      </section>;
    })}
  </div>;
}

function DeliveryState({projectId,jobId,officeId,readOnly}:{projectId:string;jobId:string;officeId:string;readOnly:boolean}) {
  const [status,setStatus]=React.useState('unavailable');
  React.useEffect(()=>{setStatus('unavailable');if(readOnly)return;let current=true;window.muxPersonal?.studioDeliveryState({projectId,jobId,...(officeId?{officeId}:{})}).then(r=>{if(current)setStatus(r.ok?r.value:'unavailable');},()=>{});return()=>{current=false;};},[projectId,jobId,officeId,readOnly]);
  return <p className="muted small">Personal delivery: {readOnly?'not projected in replay':status}</p>;
}

function ResultCard({inv,job,delta,botName}:{inv:MuxBotInvocation;job:MuxBotJob;delta:string;botName:string}) {
  const text=inv.resultText??delta;
  return <details className={'mb-out mb-inv-'+inv.status} data-inv-id={inv.id} tabIndex={-1}>
    <summary><strong>{botName}</strong> - {inv.stage} - {inv.status} - Source: {resultSource(job,inv)}{inv.failureCode&&<span className="mb-error-text"> - {inv.failureCode}</span>}</summary>
    <RichResponse text={text||'(no text output)'} messageId={inv.id} streaming={inv.finishedAt===null} sources={receiptSources([inv]).map((s,idx)=>({id:`${idx+1}`,url:s.url,...(s.title?{title:s.title}:{})}))} allowGenerativeUi={false}/>
    <details><summary>Original output</summary><CopyContent text={text}/><pre className="mb-inv-text" dir="auto">{text||'(no text output)'}</pre></details>
    <details><summary>Evidence - {inv.toolReceipts.length} tool receipts</summary>{!inv.toolReceipts.length&&<p>No tool evidence recorded.</p>}{inv.toolReceipts.map((r,i)=><details key={i}><summary>{r.title||r.kind} - {r.state} ({receiptOutcome(r)})</summary><pre className="mb-inv-text">{r.output??[r.stdout,r.stderr].filter(Boolean).join('\n')??''}</pre>{r.exitCode!=null&&<p>Exit code: {r.exitCode}</p>}</details>)}</details>
    <details><summary>Technical details</summary><p>Invocation: {inv.id} - Step: {inv.stepId} - Provider: {inv.providerId??'unavailable'}</p><p>Contract: {inv.expectedResultContract?.id??'legacy / no schema'} - Validation: {inv.acceptedResult?.state??'not recorded'}</p>{inv.failureCode&&<p role="status">{inv.failureCode}</p>}</details>
  </details>;
}
