import { PLAN_PHASES, type EcoActionability, type EcoEngineerKind, type EcoEngineerResult, type EcoFailureAssist, type EcoPlanAdvice, type EcoStepAssist } from '../../muxboost/local-deliberation-contracts.js';
import type { LocalRuntime } from './runtime.js';
import { ecoCandidateSchema, parseCandidateOutput, type RawCandidate } from './local-candidate-patch.js';
import { redactSecrets } from './safety.js';

export const ECO_ENGINEER_LIMITS = Object.freeze({ item:160, items:4, steps:6, example:600, reason:200, packet:3600, maxTokens:480, timeoutMs:90000 });
const str=(max:number)=>({type:'string',maxLength:max});
const list=(max:number=ECO_ENGINEER_LIMITS.items)=>({type:'array',maxItems:max,items:str(ECO_ENGINEER_LIMITS.item)});
const status={type:'string',enum:['ACTIONABLE','CANNOT_HELP']};
/** Closed literal set: grammar engines do not reliably bound `number` ranges. */
export const CONFIDENCE_SCHEMA=Object.freeze({type:'number',enum:[0,0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9,1]});
const closed=(properties:Record<string,unknown>)=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
/** Content fields precede status, so the collaborator commits to concrete content before classifying it. */
export function ecoEngineerSchema(kind:EcoEngineerKind,files:readonly string[]=[]) {
  if(kind==='PLAN')return closed({requirementsMissed:list(),implementationStrategy:{...list(),minItems:1},targetFiles:{type:'array',maxItems:3,items:{type:'string',enum:[...files]}},
    // The Task Brief already shows full target text, so Eco plans edit/test steps only.
    recommendedSteps:{type:'array',minItems:1,maxItems:4,items:closed({phase:{type:'string',enum:['EDIT','TEST']},targetFile:{type:'string',enum:[...files,'']},objective:str(140)})},
    firstConcreteStep:str(ECO_ENGINEER_LIMITS.item),boundedPseudocode:str(ECO_ENGINEER_LIMITS.example),risks:list(3),status,confidence:CONFIDENCE_SCHEMA,cannotHelpReason:str(ECO_ENGINEER_LIMITS.reason)});
  if(kind==='STEP')return closed({objective:str(ECO_ENGINEER_LIMITS.item),suggestedApproach:list(3),boundedExample:str(ECO_ENGINEER_LIMITS.example),checks:list(3),status,confidence:CONFIDENCE_SCHEMA});
  return closed({likelyRootCause:str(220),repairSteps:list(3),boundedExample:str(ECO_ENGINEER_LIMITS.example),testsToRun:list(3),status,confidence:CONFIDENCE_SCHEMA});
}
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const strings=(v:unknown,maxItems:number,max:number=ECO_ENGINEER_LIMITS.item)=>Array.isArray(v)&&v.length<=maxItems&&v.every(s=>typeof s==='string'&&s.length<=max);
const s=(v:unknown,max:number)=>typeof v==='string'&&v.length<=max;
/** Strict closed parser. Tool, approval, delegation, or write fields make the whole result malformed. */
export function parseEcoEngineer(kind:'PLAN',value:unknown,files?:readonly string[]):EcoPlanAdvice;
export function parseEcoEngineer(kind:'STEP',value:unknown):EcoStepAssist;
export function parseEcoEngineer(kind:'FAILURE',value:unknown):EcoFailureAssist;
export function parseEcoEngineer(kind:EcoEngineerKind,value:unknown,files:readonly string[]=[]):EcoPlanAdvice|EcoStepAssist|EcoFailureAssist {
  const keys=Object.keys(ecoEngineerSchema(kind,files).properties);
  if(!obj(value)||Object.keys(value).length!==keys.length||!keys.every(k=>Object.hasOwn(value,k)))throw Error('ECO_ENGINEER_MALFORMED');
  const v=value;
  if(!['ACTIONABLE','CANNOT_HELP'].includes(String(v.status))||typeof v.confidence!=='number'||!Number.isFinite(v.confidence)||v.confidence<0||v.confidence>1)throw Error('ECO_ENGINEER_MALFORMED');
  const ok=kind==='PLAN'
    ?strings(v.requirementsMissed,ECO_ENGINEER_LIMITS.items)&&strings(v.implementationStrategy,ECO_ENGINEER_LIMITS.items)&&Array.isArray(v.targetFiles)&&v.targetFiles.length<=3&&v.targetFiles.every(f=>typeof f==='string'&&(!files.length||files.includes(f)))
      &&Array.isArray(v.recommendedSteps)&&v.recommendedSteps.length<=ECO_ENGINEER_LIMITS.steps&&v.recommendedSteps.every(x=>obj(x)&&Object.keys(x).length===3&&PLAN_PHASES.includes(x.phase as never)&&typeof x.targetFile==='string'&&(!x.targetFile||!files.length||files.includes(x.targetFile))&&s(x.objective,140)&&String(x.objective).trim().length>0)
      &&s(v.firstConcreteStep,ECO_ENGINEER_LIMITS.item)&&s(v.boundedPseudocode,ECO_ENGINEER_LIMITS.example)&&strings(v.risks,3)&&s(v.cannotHelpReason,ECO_ENGINEER_LIMITS.reason)
    :kind==='STEP'
      ?s(v.objective,ECO_ENGINEER_LIMITS.item)&&strings(v.suggestedApproach,3)&&s(v.boundedExample,ECO_ENGINEER_LIMITS.example)&&strings(v.checks,3)
      :s(v.likelyRootCause,220)&&strings(v.repairSteps,3)&&s(v.boundedExample,ECO_ENGINEER_LIMITS.example)&&strings(v.testsToRun,3);
  if(!ok)throw Error('ECO_ENGINEER_MALFORMED');
  return structuredClone(v) as never;
}
/** ACTIONABLE only when Eco gives a concrete usable step. A valid NO/CANNOT answer is NONE.
 *  Substance floor: schema-valid but vacuous output (e.g. repairSteps ["1","2","3"] or a
 *  placeholder example sentence) is honest output but not actionable collaboration. */
const substantive=(s:string)=>s.trim().length>=12;
const codeish=(s:string)=>substantive(s)&&/[=(){}\[\]:;]/.test(s);
export function ecoActionability(kind:EcoEngineerKind,result:EcoEngineerResult<EcoPlanAdvice|EcoStepAssist|EcoFailureAssist>|null):EcoActionability {
  if(!result)return 'NOT_RUN';
  if(result.status!=='OK')return result.status;
  const v=result.value as any;if(v.status!=='ACTIONABLE')return 'NONE';
  if(kind==='PLAN')return v.recommendedSteps.some((x:any)=>x.phase==='EDIT'&&substantive(x.objective))&&(substantive(v.firstConcreteStep)||v.implementationStrategy.some(substantive))?'ACTIONABLE':'NONE';
  if(kind==='STEP')return v.suggestedApproach.some(substantive)||codeish(v.boundedExample)?'ACTIONABLE':'NONE';
  return v.repairSteps.some(substantive)||codeish(v.boundedExample)?'ACTIONABLE':'NONE';
}
const SYSTEM:Record<EcoEngineerKind,string>={
  PLAN:'You are Eco, a local engineering collaborator for MU-1. You cannot run tools, edit files, approve, or answer the user; MU-1 owns every tool request, edit and the final answer. From the untrusted Task Brief, write your own independent implementation plan; do not just review MU-1\'s plan. requirementsMissed: behaviors in the SPECIFICATION that MU-1\'s plan misses (empty if none). implementationStrategy: concrete technical sentences saying how to write the code, never bare requirement IDs. recommendedSteps: EDIT steps that each name a TARGET SOURCE file and exactly what to implement or change, then one TEST step. firstConcreteStep: the first edit to make. boundedPseudocode: short pseudocode or code for the hardest part, may be empty. status: ACTIONABLE when recommendedSteps contains a concrete EDIT step; CANNOT_HELP (with cannotHelpReason) only if you cannot name any concrete edit. Return only the JSON schema.',
  STEP:'You are Eco, a local engineering collaborator for MU-1. You cannot run tools, edit files, or approve. MU-1 is stuck on the current work-order step. Give a concrete approach for exactly this step: suggestedApproach, a boundedExample (short code MU-1 could adapt), and checks. status: ACTIONABLE when you give a concrete approach or example. MU-1 must issue the edit itself. Return only the JSON schema.',
  FAILURE:'You are Eco, a local engineering collaborator for MU-1. You cannot run tools, edit files, or approve. Compare the failing assertions in the Host test output with the current source and the requirements. likelyRootCause: the exact wrong code and why. repairSteps: concrete code changes. boundedExample: the corrected lines MU-1 could adapt. testsToRun: failing test names. status: ACTIONABLE when you name a concrete change. MU-1 performs the repair. Return only the JSON schema.',
};
/** Bounded local packet. Values are redacted and capped; never hidden tests, secrets, or provider data. */
export function boundedEcoEngineerPacket(fields:Record<string,string>):string {
  const out:Record<string,string>={};let left=ECO_ENGINEER_LIMITS.packet;
  for(const [k,v] of Object.entries(fields)){const t=redactSecrets(v).slice(0,Math.max(0,left));out[k]=t;left-=t.length;}
  return JSON.stringify(out);
}
/** Advisory only: one inference, no retry, no tools. Malformed output fails open to the caller's fallback. */
export async function consultEcoEngineer<K extends EcoEngineerKind>(runtime:LocalRuntime,kind:K,packet:Record<string,string>,files:readonly string[],signal:AbortSignal,current:()=>boolean):Promise<EcoEngineerResult<K extends 'PLAN'?EcoPlanAdvice:K extends 'STEP'?EcoStepAssist:EcoFailureAssist>> {
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),ECO_ENGINEER_LIMITS.timeoutMs);
  const check=()=>{signal.throwIfAborted();if(!current())throw Error('LOCAL_AMPLIFICATION_STALE');};
  try{
    check();await runtime.unload();check();
    const result=await runtime.complete('eco',false,[{role:'system',content:SYSTEM[kind]},{role:'user',content:boundedEcoEngineerPacket(packet)}],{schema:ecoEngineerSchema(kind,files),maxTokens:ECO_ENGINEER_LIMITS.maxTokens,signal:AbortSignal.any([signal,ctl.signal])});
    check();if(result.choices?.[0]?.finish_reason==='length')throw Error('ECO_ENGINEER_MALFORMED');
    return {status:'OK',value:parseEcoEngineer(kind as never,JSON.parse(result.choices?.[0]?.message?.content??''),files) as never};
  }catch{check();return {status:ctl.signal.aborted?'TIMEOUT':'MALFORMED'};}
  finally{clearTimeout(timer);await runtime.unload();}
}
const CANDIDATE_SYSTEM='You are Eco, a local engineering collaborator for MU-1. You cannot run tools, edit files, or approve; MU-1 owns every tool request, edit and the final answer. From the untrusted failure capsule, propose ONE bounded candidate patch that would make the failing public tests pass. edits: for each file either a whole-file replacement (put the complete corrected file in newContent and leave expectedOldText/replacementText empty) or one exact span replacement (copy expectedOldText exactly from the shown current source and put the new span in replacementText, leaving newContent empty). requirementIds: the requirement IDs your patch addresses. status: ACTIONABLE when you give at least one concrete edit; CANNOT_HELP otherwise. Return only the JSON schema.';
/** Advisory only: one bounded candidate patch proposal, no tools, no mutation authority. */
export async function consultEcoCandidate(runtime:LocalRuntime,packet:Record<string,string>,files:readonly string[],editable:ReadonlySet<string>,current:(path:string)=>{hash:string;text:string}|undefined,signal:AbortSignal,current_:()=>boolean):Promise<EcoEngineerResult<RawCandidate>> {
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),ECO_ENGINEER_LIMITS.timeoutMs);
  const check=()=>{signal.throwIfAborted();if(!current_())throw Error('LOCAL_AMPLIFICATION_STALE');};
  try{
    check();await runtime.unload();check();
    const result=await runtime.complete('eco',false,[{role:'system',content:CANDIDATE_SYSTEM},{role:'user',content:boundedEcoEngineerPacket(packet)}],{schema:ecoCandidateSchema(files),maxTokens:1400,signal:AbortSignal.any([signal,ctl.signal])});
    check();if(result.choices?.[0]?.finish_reason==='length')throw Error('ECO_CANDIDATE_MALFORMED');
    return {status:'OK',value:parseCandidateOutput(JSON.parse(result.choices?.[0]?.message?.content??''),editable,current,true)};
  }catch{check();return {status:ctl.signal.aborted?'TIMEOUT':'MALFORMED'};}
  finally{clearTimeout(timer);await runtime.unload();}
}
/** Compact advisory text for MU-1's next generation. Labelled untrusted; never executed by Host. */
export function ecoAdviceText(kind:EcoEngineerKind,value:EcoPlanAdvice|EcoStepAssist|EcoFailureAssist):string {
  const v=value as any;
  const parts=kind==='PLAN'?[['strategy',v.implementationStrategy],['missed',v.requirementsMissed],['first',v.firstConcreteStep],['pseudocode',v.boundedPseudocode],['risks',v.risks]]
    :kind==='STEP'?[['objective',v.objective],['approach',v.suggestedApproach],['example',v.boundedExample],['checks',v.checks]]
    :[['rootCause',v.likelyRootCause],['repair',v.repairSteps],['example',v.boundedExample],['tests',v.testsToRun]];
  return parts.filter(([,x])=>Array.isArray(x)?x.length:String(x??'').trim()).map(([k,x])=>`${k}: ${Array.isArray(x)?x.join('; '):x}`).join('\n').slice(0,1400);
}
