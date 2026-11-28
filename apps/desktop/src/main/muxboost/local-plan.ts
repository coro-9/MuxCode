import { PLAN_PHASES, type CollaborationBudgetState, type EcoPlanAdvice, type LocalPlanCandidate, type LocalWorkOrder, type PlanPhase, type PlanRequirement, type PlanStep } from '../../muxboost/local-deliberation-contracts.js';
import type { Mu1TaskClass } from '../../muxboost/local-amplification-contracts.js';
import { anchorCoverage, type LocalTaskBriefV2 } from './local-task-brief.js';

export const PLAN_LIMITS = Object.freeze({ minRequirements:3, maxRequirements:8, minSteps:2, maxSteps:8, summary:160, requirement:140, evidence:60, objective:140, doneWhen:100, risk:120, maxRisks:3, maxTargets:4, maxWorkOrderSteps:14 });
const str=(max:number)=>({type:'string',maxLength:max});
/** Grammar for the planning phase. File names are a closed enum of Host-known brief files. */
export function planCandidateSchema(files:readonly string[]) {
  const file={type:'string',enum:[...files]};
  return {type:'object',properties:{
    taskSummary:str(PLAN_LIMITS.summary),
    requirements:{type:'array',minItems:PLAN_LIMITS.minRequirements,maxItems:PLAN_LIMITS.maxRequirements,items:{type:'object',properties:{id:{type:'string',pattern:'^R[1-8]$'},requirement:str(PLAN_LIMITS.requirement),evidenceSource:str(PLAN_LIMITS.evidence)},required:['id','requirement','evidenceSource'],additionalProperties:false}},
    targetFiles:{type:'array',minItems:1,maxItems:PLAN_LIMITS.maxTargets,items:file},
    steps:{type:'array',minItems:PLAN_LIMITS.minSteps,maxItems:PLAN_LIMITS.maxSteps,items:{type:'object',properties:{id:{type:'string',pattern:'^S[1-8]$'},phase:{type:'string',enum:[...PLAN_PHASES]},targetFile:{type:'string',enum:[...files,'']},objective:str(PLAN_LIMITS.objective),doneWhen:str(PLAN_LIMITS.doneWhen)},required:['id','phase','targetFile','objective','doneWhen'],additionalProperties:false}},
    risks:{type:'array',maxItems:PLAN_LIMITS.maxRisks,items:str(PLAN_LIMITS.risk)},
    firstExecutionStepId:{type:'string',pattern:'^S[1-8]$'},
    confidence:{type:'number',enum:[0,0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9,1]},
  },required:['taskSummary','requirements','targetFiles','steps','risks','firstExecutionStepId','confidence'],additionalProperties:false};
}
export interface PlanContext { files:ReadonlySet<string>; editable:ReadonlySet<string>; mutating:boolean; testsAvailable:boolean }
export function planContext(brief:LocalTaskBriefV2,mutating:boolean):PlanContext {
  const editable=new Set(brief.targetSource.map(f=>f.path));
  return {files:new Set([...brief.specification,...brief.targetSource].map(f=>f.path).concat(brief.publicTests.map(t=>t.path))),editable,mutating,testsAvailable:brief.publicTests.length>0||brief.runtimeFacts.some(f=>f.startsWith('Tests:'))};
}
export type PlanParse = { valid:true; plan:LocalPlanCandidate; normalized:string[] } | { valid:false; reason:string };
const INERT=/<\/?(?:tool_call|function|param)\b|<\|/i;
const text=(v:unknown,max:number,min=1)=>typeof v==='string'&&v.trim().length>=min&&v.length<=max&&!INERT.test(v);
const exact=(v:Record<string,unknown>,k:readonly string[])=>Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const doneFor=(phase:PlanPhase,target?:string)=>phase==='EDIT'?`Host records an applied edit${target?' to '+target:''}.`:phase==='TEST'?'Host records a test receipt.':phase==='VERIFY'?'Host test receipt passes after the last edit.':`Host records a read${target?' of '+target:''}.`;
/** Host checks shared by every plan source: grounded files, edit scope, ordering, and caps. */
function validateSteps(steps:PlanStep[],ctx:PlanContext,targets:readonly string[]):string|null {
  if(steps.length<PLAN_LIMITS.minSteps||steps.length>PLAN_LIMITS.maxWorkOrderSteps)return 'STEP_COUNT';
  if(new Set(steps.map(s=>s.id)).size!==steps.length)return 'DUPLICATE_STEP_ID';
  for(const s of steps){
    if(!PLAN_PHASES.includes(s.phase))return 'STEP_PHASE';
    if(s.targetFile!==undefined&&!ctx.files.has(s.targetFile))return 'STEP_TARGET_UNKNOWN';
    if(s.phase==='EDIT'&&(!s.targetFile||!ctx.editable.has(s.targetFile)||!targets.includes(s.targetFile)))return 'EDIT_TARGET_NOT_EDITABLE';
  }
  if(ctx.mutating&&!steps.some(s=>s.phase==='EDIT'))return 'NO_EDIT_STEP';
  return null;
}
/** Deterministic normalization: when tests exist, a TEST step follows the final EDIT. */
function normalizeSteps(steps:PlanStep[],ctx:PlanContext,prefix='S'):{steps:PlanStep[];normalized:string[]} {
  const normalized:string[]=[];const last=steps.map(s=>s.phase).lastIndexOf('EDIT');
  if(ctx.testsAvailable&&last>=0&&!steps.slice(last+1).some(s=>s.phase==='TEST'||s.phase==='VERIFY')){
    let n=steps.length+1;while(steps.some(s=>s.id===prefix+n))n++;
    steps=[...steps,{id:prefix+n,phase:'TEST',objective:'Run the public tests after the edits.',doneWhen:doneFor('TEST')}];normalized.push('APPENDED_TEST_STEP');
  }
  return {steps,normalized};
}
/** Strict closed parser. No tool names, code, or extra fields acquire meaning. */
export function parsePlanCandidate(value:unknown,ctx:PlanContext):PlanParse {
  if(!obj(value)||!exact(value,['taskSummary','requirements','targetFiles','steps','risks','firstExecutionStepId','confidence']))return {valid:false,reason:'PLAN_SHAPE'};
  const v=value;
  if(!text(v.taskSummary,PLAN_LIMITS.summary))return {valid:false,reason:'PLAN_SUMMARY'};
  if(!Array.isArray(v.requirements)||v.requirements.length<PLAN_LIMITS.minRequirements||v.requirements.length>PLAN_LIMITS.maxRequirements)return {valid:false,reason:'REQUIREMENT_COUNT'};
  const requirements:PlanRequirement[]=[];
  for(const r of v.requirements){if(!obj(r)||!exact(r,['id','requirement','evidenceSource'])||typeof r.id!=='string'||!/^R[1-8]$/.test(r.id)||!text(r.requirement,PLAN_LIMITS.requirement)||!text(r.evidenceSource,PLAN_LIMITS.evidence))return {valid:false,reason:'REQUIREMENT_SHAPE'};requirements.push({id:r.id,requirement:r.requirement as string,evidenceSource:r.evidenceSource as string});}
  if(new Set(requirements.map(r=>r.id)).size!==requirements.length)return {valid:false,reason:'DUPLICATE_REQUIREMENT_ID'};
  if(!Array.isArray(v.targetFiles)||!v.targetFiles.length||v.targetFiles.length>PLAN_LIMITS.maxTargets||!v.targetFiles.every(f=>typeof f==='string'&&ctx.files.has(f)))return {valid:false,reason:'TARGET_FILES'};
  const targetFiles=[...new Set(v.targetFiles as string[])];
  if(!Array.isArray(v.steps)||v.steps.length<PLAN_LIMITS.minSteps||v.steps.length>PLAN_LIMITS.maxSteps)return {valid:false,reason:'STEP_COUNT'};
  const steps:PlanStep[]=[];
  for(const s of v.steps){
    if(!obj(s)||!exact(s,['id','phase','targetFile','objective','doneWhen'])||typeof s.id!=='string'||!/^S[1-8]$/.test(s.id)||typeof s.phase!=='string'||typeof s.targetFile!=='string'||!text(s.objective,PLAN_LIMITS.objective)||!text(s.doneWhen,PLAN_LIMITS.doneWhen))return {valid:false,reason:'STEP_SHAPE'};
    steps.push({id:s.id,phase:s.phase as PlanPhase,...(s.targetFile?{targetFile:s.targetFile}:{}),objective:s.objective as string,doneWhen:s.doneWhen as string});
  }
  const bad=validateSteps(steps,ctx,targetFiles);if(bad)return {valid:false,reason:bad};
  if(!Array.isArray(v.risks)||v.risks.length>PLAN_LIMITS.maxRisks||!v.risks.every(r=>text(r,PLAN_LIMITS.risk,0)))return {valid:false,reason:'RISKS'};
  if(typeof v.firstExecutionStepId!=='string'||!steps.some(s=>s.id===v.firstExecutionStepId))return {valid:false,reason:'FIRST_STEP'};
  if(typeof v.confidence!=='number'||!Number.isFinite(v.confidence)||v.confidence<0||v.confidence>1)return {valid:false,reason:'CONFIDENCE'};
  const n=normalizeSteps(steps,ctx);
  return {valid:true,plan:{version:1,taskSummary:v.taskSummary as string,requirements,targetFiles,steps:n.steps,risks:v.risks as string[],firstExecutionStepId:v.firstExecutionStepId,confidence:v.confidence},normalized:n.normalized};
}
/** An ACTIONABLE Eco plan may become a candidate; Eco still never executes it. */
export function ecoPlanCandidate(advice:EcoPlanAdvice,ctx:PlanContext,mu1:LocalPlanCandidate|null):PlanParse {
  if(advice.status!=='ACTIONABLE')return {valid:false,reason:'ECO_NOT_ACTIONABLE'};
  const targetFiles=[...new Set(advice.targetFiles.filter(f=>ctx.files.has(f)))];
  const raw:PlanStep[]=advice.recommendedSteps.map((s,i)=>({id:'S'+(i+1),phase:s.phase,...(s.targetFile?{targetFile:s.targetFile}:{}),objective:s.objective,doneWhen:doneFor(s.phase,s.targetFile||undefined)}));
  for(const s of raw)if(s.targetFile&&!targetFiles.includes(s.targetFile)&&ctx.files.has(s.targetFile))targetFiles.push(s.targetFile);
  if(!targetFiles.length)return {valid:false,reason:'TARGET_FILES'};
  // Advisory candidates are normalized BEFORE validation so a single concrete Eco EDIT step earns its TEST step.
  const n=normalizeSteps(raw,ctx);
  const bad=validateSteps(n.steps,ctx,targetFiles);if(bad)return {valid:false,reason:bad};
  const base=mu1?.requirements??[];
  const extra=(mu1?advice.requirementsMissed:[...advice.implementationStrategy,...advice.requirementsMissed]).filter(t=>text(t,PLAN_LIMITS.requirement));
  const requirements=[...base,...extra.map((requirement,i)=>({id:'R'+(base.length+i+1),requirement,evidenceSource:'ECO_PLAN'}))].slice(0,PLAN_LIMITS.maxRequirements);
  if(!requirements.length)return {valid:false,reason:'REQUIREMENT_COUNT'};
  return {valid:true,plan:{version:1,taskSummary:(mu1?.taskSummary??advice.firstConcreteStep??'Eco plan').slice(0,PLAN_LIMITS.summary)||'Eco plan',requirements,targetFiles,steps:n.steps,risks:advice.risks.slice(0,PLAN_LIMITS.maxRisks),firstExecutionStepId:n.steps.find(s=>s.phase!=='READ')?.id??n.steps[0]!.id,confidence:advice.confidence},normalized:n.normalized};
}
export const planText=(p:LocalPlanCandidate)=>[p.taskSummary,...p.requirements.map(r=>r.requirement),...p.steps.map(s=>s.objective+' '+(s.targetFile??''))].join('\n');
export const ecoText=(a:EcoPlanAdvice)=>[...a.requirementsMissed,...a.implementationStrategy,...a.recommendedSteps.map(s=>s.objective+' '+s.targetFile),a.firstConcreteStep,a.boundedPseudocode].join('\n');
export function planCoverage(anchors:readonly string[],candidate:string):number { return anchorCoverage(anchors,candidate); }

const deepFreeze=<T>(value:T):T=>{if(value&&typeof value==='object'){for(const v of Object.values(value))deepFreeze(v);Object.freeze(value);}return value;};
/** Host-built, frozen per execution generation. Carries no tool authority. */
export function freezeWorkOrder(o:{source:LocalWorkOrder['source'];plan:LocalPlanCandidate;generation:number;taskClass:Mu1TaskClass;brief:LocalTaskBriefV2;budget:CollaborationBudgetState;ecoFeedback?:string;start?:number}):LocalWorkOrder {
  const first=o.start??Math.max(0,o.plan.steps.findIndex(s=>s.id===o.plan.firstExecutionStepId));
  return {version:1,generation:o.generation,source:o.source,taskClass:o.taskClass,
    requirements:deepFreeze(o.plan.requirements.map(r=>({...r}))),steps:deepFreeze(o.plan.steps.map(s=>({...s}))),currentStep:first,
    verificationTargets:deepFreeze(o.brief.publicTests.map(t=>t.path)),sourceHashes:deepFreeze(o.brief.sourceHashes.map(s=>({...s}))),
    collaborationBudget:deepFreeze({...o.budget}),ecoFeedback:(o.ecoFeedback??'').slice(0,900)};
}
/** Recovery yields a new frozen generation. When the plan's next step is already an EDIT (e.g. a test-first plan),
 * it is reused with the failure facts; otherwise one Host-authored repair EDIT + TEST pair is inserted. */
export function withRepairSteps(order:LocalWorkOrder,at:number,repair:number,brief:LocalTaskBriefV2,budget:CollaborationBudgetState,target?:string,failing:readonly string[]=[]):LocalWorkOrder {
  const names=failing.slice(0,4).join(', ');
  const steps:PlanStep[]=order.steps[at+1]?.phase==='EDIT'?[...order.steps]:[...order.steps.slice(0,at+1),
    {id:'F'+repair,phase:'EDIT' as const,...(target?{targetFile:target}:{}),objective:(`Repair ${target??'the target file'}: the failing public tests${names?` (${names})`:''} must pass; satisfy the work-order requirements.`).slice(0,PLAN_LIMITS.objective),doneWhen:'Apply the repair edit; the next TEST step must pass.'},
    {id:'T'+repair,phase:'TEST' as const,objective:'Re-run the public tests after the repair.',doneWhen:doneFor('TEST')},
    ...order.steps.slice(at+1)].slice(0,PLAN_LIMITS.maxWorkOrderSteps);
  return freezeWorkOrder({source:order.source,plan:{version:1,taskSummary:'',requirements:[...order.requirements],targetFiles:[],steps,risks:[],firstExecutionStepId:steps[at+1]!.id,confidence:1},generation:order.generation+1,taskClass:order.taskClass,brief,budget,ecoFeedback:order.ecoFeedback,start:at+1});
}
/** After MU-1 adopts a candidate patch, the Host inserts one TEST step so the real public tests verify it. */
export function withCandidateTestStep(order:LocalWorkOrder,at:number,round:number,brief:LocalTaskBriefV2,budget:CollaborationBudgetState):LocalWorkOrder {
  const steps:PlanStep[]=[...order.steps.slice(0,at+1),
    {id:'C'+round,phase:'TEST' as const,objective:'Re-run the public tests after the adopted candidate patch.',doneWhen:doneFor('TEST')},
    ...order.steps.slice(at+1)].slice(0,PLAN_LIMITS.maxWorkOrderSteps);
  return freezeWorkOrder({source:order.source,plan:{version:1,taskSummary:'',requirements:[...order.requirements],targetFiles:[],steps,risks:[],firstExecutionStepId:steps[at+1]!.id,confidence:1},generation:order.generation+1,taskClass:order.taskClass,brief,budget,ecoFeedback:order.ecoFeedback,start:at+1});
}
