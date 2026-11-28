import { MU1_TASK_CLASSES, type Mu1TaskClass, type Mu1ToolBelt, type Mu1AmplificationSettings, type LocalAmplificationDecisionInput, type LocalAmplificationDecisionResult, type LocalAmplificationDecisionProvider } from '../../muxboost/local-amplification-contracts.js';
import { SavingsDecisionError } from '../savings-decision.js';

const read = ['answer','find_files','search_repo','read_file_range','outline_file','find_symbol','find_import','structural_search'];
const edit = ['APPLY_PATCH','WRITE_FILE'];
export const MU1_TOOL_BELTS: Readonly<Record<Mu1ToolBelt,readonly string[]>> = Object.freeze({
  GENERAL_SAFE:Object.freeze(['answer']), READ_TRACE:Object.freeze([...read]),
  PYTHON_BUILD:Object.freeze([...read,'read_small_file',...edit,'run_python_compile','run_python_tests']),
  JS_TS_BUILD:Object.freeze([...read,...edit]), TEST_REPAIR:Object.freeze([...read,'read_small_file',...edit,'run_python_compile','run_python_tests']),
  DATA_JSON:Object.freeze([...read,'query_json']), DATA_SQLITE:Object.freeze([...read,'query_sqlite']),
  RESEARCH_READONLY:Object.freeze([...read]),
  ALL_SAFE_LOCAL:Object.freeze([...read,...edit,'query_json','query_yaml','query_sqlite','git_log','git_file_at','run_python_tests']),
});
export const LOCAL_AMPLIFICATION_WEB_SEARCH = 'DEFERRED_NO_SAFE_EXISTING_PROVIDER' as const;
export function amplificationSettings(value:unknown):Mu1AmplificationSettings {
  if(value===undefined)return {enabled:false,router:'jev',maxEcoConsults:2,research:'off'};
  const v=value as Mu1AmplificationSettings;
  if(!v || Object.keys(v).some(k=>!['enabled','router','maxEcoConsults','research'].includes(k)) || typeof v.enabled!=='boolean' || v.router!=='jev' || ![0,1,2].includes(v.maxEcoConsults) || !['auto','off'].includes(v.research))throw Error('INVALID_LOCAL_AMPLIFICATION_SETTINGS');
  return {...v};
}
export function beltFor(task:Mu1TaskClass):Mu1ToolBelt {
  return ({GENERAL:'GENERAL_SAFE',CODE_READ:'READ_TRACE',CODE_TRACE:'READ_TRACE',PYTHON_BUILD:'PYTHON_BUILD',JS_TS_BUILD:'JS_TS_BUILD',TEST_REPAIR:'TEST_REPAIR',DATA_JSON:'DATA_JSON',DATA_SQLITE:'DATA_SQLITE',RESEARCH:'RESEARCH_READONLY',OTHER_SAFE:'READ_TRACE'} as const)[task];
}
/** Only closed semantic features cross the Jev boundary. No request, paths, source, plan, or error text. */
export function amplificationInput(task:string,files:readonly string[],ecoAvailable:boolean):LocalAmplificationDecisionInput {
  const mutationRequested=/\b(implement|build|create|edit|modify|fix|repair|write)\b/i.test(task);
  const testsRequested=/\b(test|tests|testing|verify|verification)\b/i.test(task);
  const language=/\bpython\b|\.py\b/i.test(task)||files.some(p=>p.endsWith('.py'))?'python':/\b(javascript|typescript)\b|\.[jt]sx?\b/i.test(task)||files.some(p=>/\.[jt]sx?$/.test(p))?'js_ts':'other';
  const taskClass:Mu1TaskClass=/\b(sqlite|sql|database)\b/i.test(task)?'DATA_SQLITE':/\bjson\b/i.test(task)&&!mutationRequested?'DATA_JSON':mutationRequested&&language==='python'?'PYTHON_BUILD':mutationRequested&&language==='js_ts'?'JS_TS_BUILD':/\b(repair|fix)\b/i.test(task)&&testsRequested?'TEST_REPAIR':/\b(trace|caller|dependency)\b/i.test(task)?'CODE_TRACE':/\b(research|internet|web)\b/i.test(task)?'RESEARCH':files.length?'CODE_READ':'GENERAL';
  return {phase:'PRE_TASK',taskClass,complexity:mutationRequested&&testsRequested?'HIGH':mutationRequested||/\b(then|multi-step|complex|risk)\b/i.test(task)?'MEDIUM':'LOW',projectAttached:files.length>0,language,mutationRequested,testsRequested,ecoAvailable,consultsUsed:0,failureCount:0};
}
export function fallbackDecision(input:LocalAmplificationDecisionInput,reasonCode='HOST_FALLBACK'):LocalAmplificationDecisionResult {
  const consult=input.ecoAvailable&&input.consultsUsed<2&&(input.mutationRequested||input.complexity!=='LOW'||input.failureCount>0||input.progressState==='NO_PROGRESS');
  return {taskClass:input.taskClass,complexity:input.complexity,toolBelt:beltFor(input.taskClass),ecoPlanningConsult:consult?'RUN':'SKIP',ecoConsultBudget:consult?2:0,researchNeed:'NONE',...(input.phase==='FAILURE'?{recovery:consult?'RUN_ECO_FAILURE_CONSULT' as const:'MU1_RETRY_WITH_HOST_FACTS' as const}:input.phase==='QUESTION'?{recovery:'DENY' as const}:{}),confidence:null,reasonCode,fallbackUsed:true,latencyMs:0,inputTokens:null,outputTokens:null};
}
export async function resolveAmplificationDecision(provider:LocalAmplificationDecisionProvider|null,input:LocalAmplificationDecisionInput,signal:AbortSignal,current:()=>boolean):Promise<LocalAmplificationDecisionResult> {
  const check=()=>{signal.throwIfAborted();if(!current())throw Error('LOCAL_AMPLIFICATION_STALE');};check();
  if(!provider)return fallbackDecision(input,'JEV_UNAVAILABLE');
  const ctl=new AbortController();const timeout=setTimeout(()=>ctl.abort(),1600);const combined=AbortSignal.any([signal,ctl.signal]);
  let abort:()=>void=()=>{};
  const started=Date.now();
  try {
    const result=await Promise.race([provider.decide(input,combined),new Promise<never>((_,reject)=>{abort=()=>reject(Error('JEV_TIMEOUT_OR_STOP'));combined.addEventListener('abort',abort,{once:true});if(combined.aborted)abort();})]);check();
    if(!MU1_TASK_CLASSES.includes(result.taskClass) || !Object.hasOwn(MU1_TOOL_BELTS,result.toolBelt) || result.toolBelt!==beltFor(result.taskClass) || !['LOW','MEDIUM','HIGH'].includes(result.complexity) || !['SKIP','RUN'].includes(result.ecoPlanningConsult) || ![0,1,2].includes(result.ecoConsultBudget) || !['NONE','OPTIONAL','REQUIRED_IF_AVAILABLE'].includes(result.researchNeed) || (input.phase==='FAILURE'&&!['MU1_RETRY_WITH_HOST_FACTS','RUN_ECO_FAILURE_CONSULT','STOP_AND_REPORT'].includes(result.recovery??'')) || (input.phase==='QUESTION'&&!['ALLOW_ECO','DENY','STOP_COLLABORATION'].includes(result.recovery??'')))return fallbackDecision(input,'JEV_INVALID');
    if(typeof result.confidence!=='number'||!Number.isFinite(result.confidence)||result.confidence<0.7||result.confidence>1)return {...fallbackDecision(input,'JEV_LOW_CONFIDENCE'),confidence:result.confidence,latencyMs:result.latencyMs,inputTokens:result.inputTokens,outputTokens:result.outputTokens};
    return {...result,ecoPlanningConsult:input.ecoAvailable?result.ecoPlanningConsult:'SKIP',ecoConsultBudget:input.ecoAvailable?result.ecoConsultBudget:0};
  } catch(error) {check();return {...fallbackDecision(input,error instanceof SavingsDecisionError?`JEV_${error.reason.replaceAll('-','_').toUpperCase()}`:'JEV_TIMEOUT_OR_INVALID'),latencyMs:Date.now()-started};}
  finally{clearTimeout(timeout);combined.removeEventListener('abort',abort);ctl.abort();}
}
