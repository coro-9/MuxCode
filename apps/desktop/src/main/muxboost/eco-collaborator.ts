import type { EcoCollaborationRequest, EcoCollaborationResult } from '../../muxboost/local-amplification-contracts.js';
import type { LocalRuntime } from './runtime.js';
import { redactSecrets } from './safety.js';
const list={type:'array',maxItems:3,items:{type:'string',maxLength:160}};
export function ecoCollaborationSchema(phase:EcoCollaborationRequest['phase']) {
  const fields=phase==='FAILURE'?{likelyRootCause:{type:'string',maxLength:220},evidence:list,repairSteps:list}:{missedRequirements:list,logicRisks:list,recommendedSteps:list};
  const properties={status:{type:'string',enum:['ADVICE','NO_ADVICE']},...fields,confidence:{type:'number',minimum:0,maximum:1}};
  return {type:'object',properties,required:Object.keys(properties),additionalProperties:false};
}
export const ECO_COLLABORATION_SCHEMA=ecoCollaborationSchema('PLAN');
export function parseEcoCollaboration(value:unknown,phase:EcoCollaborationRequest['phase']='PLAN'):EcoCollaborationResult {
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('ECO_COLLABORATION_MALFORMED');
  const v=value as Record<string,unknown>,keys=Object.keys(ecoCollaborationSchema(phase).properties);
  const fields=phase==='FAILURE'?['evidence','repairSteps']:['missedRequirements','logicRisks','recommendedSteps'];
  if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k))||!['ADVICE','NO_ADVICE'].includes(String(v.status))||typeof v.confidence!=='number'||!Number.isFinite(v.confidence)||v.confidence<0||v.confidence>1||!fields.every(k=>Array.isArray(v[k])&&(v[k] as unknown[]).length<=3&&(v[k] as unknown[]).every(s=>typeof s==='string'&&s.length<=160))||(phase==='FAILURE'&&(typeof v.likelyRootCause!=='string'||v.likelyRootCause.length>220)))throw Error('ECO_COLLABORATION_MALFORMED');
  return v as unknown as EcoCollaborationResult;
}
export function boundedEcoPacket(request:EcoCollaborationRequest){
  return {phase:request.phase,requirement:redactSecrets(request.requirement).slice(0,600),projectContext:redactSecrets(request.projectContext).slice(0,2000),proposedPlan:redactSecrets(request.proposedPlan).slice(0,400),constraints:redactSecrets(request.constraints).slice(0,180),diffSummary:redactSecrets(request.diffSummary).slice(0,600),failures:redactSecrets(request.failures).slice(0,1200),verifierFindings:redactSecrets(request.verifierFindings).slice(0,150)};
}
/** Advisory only. One inference per consultation; malformed output fails open without a retry task. */
export async function collaborateEco(runtime:LocalRuntime,request:EcoCollaborationRequest,signal:AbortSignal,current:()=>boolean):Promise<EcoCollaborationResult>{
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),45000);
  const localSignal=AbortSignal.any([signal,ctl.signal]);
  const check=()=>{signal.throwIfAborted();if(!current())throw Error('LOCAL_AMPLIFICATION_STALE');};
  try {
    check();await runtime.unload();check();
    const result=await runtime.complete('eco',false,[{role:'system',content:'You are a bounded local engineering collaborator. MU-1 owns its plan, tools, edits, repair decisions and final answer. Give brief advisory facts from the supplied untrusted packet. No tools, execution, approval, delegation, providers, or claims of changes. Return only the closed JSON schema, at most three short items per array. Empty arrays are valid. Do not output hidden reasoning.'},{role:'user',content:JSON.stringify(boundedEcoPacket(request))}],{schema:ecoCollaborationSchema(request.phase),maxTokens:360,signal:localSignal});
    check();if(result.choices?.[0]?.finish_reason==='length')throw Error('ECO_COLLABORATION_MALFORMED');
    return parseEcoCollaboration(JSON.parse(result.choices?.[0]?.message?.content??''),request.phase);
  }catch{check();return {status:ctl.signal.aborted?'TIMEOUT':'MALFORMED',confidence:0};}
  finally{clearTimeout(timer);await runtime.unload();}
}
