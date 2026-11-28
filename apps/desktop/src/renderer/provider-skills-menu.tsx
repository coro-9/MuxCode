import {useEffect,useState} from 'react';
import type {ProviderId,ScopedProviderSkill} from '@muse-code-desktop/shared-contracts';
import type {en} from './locales/en.js';
export interface ProviderSkillsMenuRow{
  readonly providerId:ProviderId;
  readonly name:string;
  readonly modelLabel:string|null;
  readonly canUse:boolean;
  readonly skills:readonly ScopedProviderSkill[];
  readonly runtimeNote:string|null;
  readonly busy:string|null;
  readonly error:string|null;
}
/** A submenu replaces the parent list; enablement is owned by the shared store. */
export function ProviderSkillsMenu({t,providers,onToggle,onUse,onManage}:{t:typeof en;providers:readonly ProviderSkillsMenuRow[];onToggle:(skill:ScopedProviderSkill)=>void;onUse:(skill:ScopedProviderSkill)=>void;onManage:()=>void}):React.ReactElement{
  const [provider,setProvider]=useState<ProviderId|null>(null),[query,setQuery]=useState('');
  const row=providers.find(p=>p.providerId===provider);
  const scope=providers.map(p=>p.providerId+':'+p.modelLabel+':'+p.canUse).join('|');
  useEffect(()=>{setProvider(null);setQuery('');},[scope]);
  if(!row)return <div className="provider-skills-menu" data-skills-level="providers"><p className="pop-title">{t.skills}</p><ul className="pop-list">
    {providers.map(p=><li key={p.providerId}><button type="button" className="pop-item" aria-haspopup="menu" onClick={()=>{setProvider(p.providerId);setQuery('');}}>{p.name}<span aria-hidden="true">›</span></button></li>)}
    {providers.length===0&&<li className="pop-note">{t.noProviderSkills}</li>}
  </ul><div className="pop-foot"><button type="button" onClick={onManage}>{t.manageSkills}</button></div></div>;
  const matches=(s:ScopedProviderSkill):boolean=>!query.trim()||`${s.displayName} ${s.description??''}`.toLowerCase().includes(query.trim().toLowerCase());
  return <div className="provider-skills-menu" data-skills-level={row.providerId}>
    <button type="button" className="pop-item" onClick={()=>{setProvider(null);setQuery('');}}>‹ {t.skillsBack}</button>
    <p className="pop-title">{row.name}</p><p className="pop-note">{row.modelLabel??t.skillsChooseModel}</p>
    <div className="pop-search"><input aria-label={t.skillsSearch} value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}/></div>
    {row.error&&<p className="pop-note" role="alert">{row.error}</p>}
    <div className="provider-skills-scroll">
    {(['provider-runtime','muxcode-bundled']as const).map(source=><section key={source} aria-label={source==='provider-runtime'?t.skillsRuntime:t.skillsMuxCode}>
      <p className="pop-group">{source==='provider-runtime'?t.skillsRuntime:t.skillsMuxCode}</p>
      {source==='provider-runtime'&&row.runtimeNote&&<p className="pop-note">{row.runtimeNote}</p>}
      <ul className="pop-list">{row.skills.filter(s=>s.providerId===row.providerId&&s.source===source&&matches(s)).map(s=><li key={s.skillId} className="pop-item-wrap">
        <div className="pop-item"><span className="pop-main"><strong>{s.displayName}</strong><small className="muted">{s.description}</small><small className="muted">{s.sourceLabel}</small></span>
        <button type="button" role="switch" aria-checked={s.enabled} aria-label={s.displayName} disabled={!s.toggleSupported||row.busy!==null} onClick={()=>onToggle(s)}>{s.enabled?t.skillDisable:t.skillEnable}</button></div>
        {row.canUse&&s.enabled&&<button type="button" className="pop-item" onClick={()=>onUse(s)}>{t.skillsUse} {s.displayName}</button>}
      </li>)}</ul>
      {source==='muxcode-bundled'&&!row.skills.some(s=>s.source===source)&&<p className="pop-note">{t.skillsNoBundled}</p>}
    </section>)}
    </div>
    <div className="pop-foot"><button type="button" onClick={onManage}>{t.manageSkills}</button></div>
  </div>;
}
