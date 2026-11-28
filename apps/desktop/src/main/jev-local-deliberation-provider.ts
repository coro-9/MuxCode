import { CANDIDATE_ARBITRATION_CHOICES, FAILURE_RECOVERY_CHOICES, PLAN_ARBITRATION_CHOICES, STEP_PROGRESS_CHOICES, type DeliberationQuestion, type LocalDeliberationDecisionProvider } from '../muxboost/local-deliberation-contracts.js';
import { MU1_TASK_CLASSES } from '../muxboost/local-amplification-contracts.js';
import { jevAskChoice, JEV_MODEL, type JevProviderOptions } from './jev-savings-provider.js';

const QUESTION_ID='local_deliberation';
const CRITERIA:Record<DeliberationQuestion['kind'],Record<string,string>>={
  PLAN_ARBITRATION:{
    USE_MU1_PLAN:'MU-1 plan is valid and adequate; freeze it as the work order.',
    USE_ECO_PLAN:'Eco plan is valid and covers the task materially better; freeze it as the work order. MU-1 still executes every step.',
    MU1_REVISE_WITH_ECO_FEEDBACK:'Ask MU-1 for one revised plan using Eco feedback, then freeze it.',
    INSUFFICIENT_PLAN_STOP:'No usable plan; stop and report.',
  },
  STEP_PROGRESS:{
    CONTINUE_WITH_STEP_REMINDER:'Continue the same step with a Host reminder.',
    RUN_ECO_STEP_ASSIST:'One bounded Eco consultation for this edit step would help MU-1 issue the edit.',
    CANDIDATE_PATCH:'The step is stalled after a real mutation with failed-test evidence: generate one MU-1 and one Eco candidate patch, evaluate both in isolated scratch, arbitrate, and let MU-1 adopt one.',
    REPLAN_ONCE:'The work order is not executable; let MU-1 replan once.',
    STOP:'Stop and report current facts.',
  },
  FAILURE_RECOVERY:{
    MU1_REPAIR_FROM_TEST_FACTS:'MU-1 can repair directly from the Host test facts.',
    ECO_FAILURE_ASSIST:'One bounded Eco failure diagnosis would help before MU-1 repairs.',
    CANDIDATE_PATCH:'Generate one MU-1 and one Eco candidate patch, evaluate both in isolated scratch, arbitrate, and let MU-1 adopt one.',
    REPLAN_ONCE:'The failure shows the plan is wrong; let MU-1 replan once.',
    STOP:'Stop and report current facts.',
  },
  CANDIDATE_ARBITRATION:{
    USE_MU1_CANDIDATE:'Recommend the MU-1 candidate patch for MU-1 adoption review.',
    USE_ECO_CANDIDATE:'Recommend the Eco candidate patch for MU-1 adoption review; MU-1 still decides and issues the adoption request.',
    MU1_REVISE:'No candidate is good enough; MU-1 repairs from the test facts instead.',
    STOP:'Stop and report current facts.',
  },
};
const CLOSED={PLAN_ARBITRATION:PLAN_ARBITRATION_CHOICES,STEP_PROGRESS:STEP_PROGRESS_CHOICES,FAILURE_RECOVERY:FAILURE_RECOVERY_CHOICES,CANDIDATE_ARBITRATION:CANDIDATE_ARBITRATION_CHOICES} as const;
const n=(v:unknown,max:number)=>typeof v==='number'&&Number.isFinite(v)?Math.max(0,Math.min(max,Math.round(v*10)/10)):0;
const b=(v:unknown)=>v===true;
const e=<T extends string>(v:unknown,allowed:readonly T[],fallback:T):T=>allowed.includes(v as T)?v as T:fallback;
/** Allowlisted primitive facts only. Never request text, paths, source, plans, errors, or secrets. */
export function jevDeliberationState(q:DeliberationQuestion):Record<string,unknown> {
  const f=q.facts as unknown as Record<string,unknown>,taskClass=e(f.taskClass,MU1_TASK_CLASSES,'OTHER_SAFE');
  if(q.kind==='PLAN_ARBITRATION')return {kind:q.kind,taskClass,anchorCount:n(f.anchorCount,24),mu1Valid:b(f.mu1Valid),mu1Coverage:n(f.mu1Coverage,24),mu1Steps:n(f.mu1Steps,12),mu1HasEdit:b(f.mu1HasEdit),mu1HasTest:b(f.mu1HasTest),mu1Confidence:n(f.mu1Confidence,1),ecoValid:b(f.ecoValid),ecoActionability:e(f.ecoActionability,['ACTIONABLE','NONE','MALFORMED','TIMEOUT','NOT_RUN'] as const,'NOT_RUN'),ecoCoverage:n(f.ecoCoverage,24),ecoSteps:n(f.ecoSteps,12),ecoHasEdit:b(f.ecoHasEdit),ecoHasTest:b(f.ecoHasTest),ecoConfidence:n(f.ecoConfidence,1),available:[...q.available].filter(c=>(PLAN_ARBITRATION_CHOICES as readonly string[]).includes(c))};
  if(q.kind==='STEP_PROGRESS')return {kind:q.kind,taskClass,stepPhase:e(f.stepPhase,['READ','EDIT','TEST','VERIFY'] as const,'READ'),stepIndex:n(f.stepIndex,12),stepCount:n(f.stepCount,12),noProgressCount:n(f.noProgressCount,24),ecoAvailable:b(f.ecoAvailable),ecoStepAssistUsed:b(f.ecoStepAssistUsed),replanUsed:b(f.replanUsed),mutationsApplied:n(f.mutationsApplied,6),generationsUsed:n(f.generationsUsed,24),candidateAvailable:b(f.candidateAvailable),candidateReachableLater:b(f.candidateReachableLater),ecoLastSlot:b(f.ecoLastSlot),available:[...q.available].filter(c=>(STEP_PROGRESS_CHOICES as readonly string[]).includes(c))};
  if(q.kind==='CANDIDATE_ARBITRATION')return {kind:q.kind,taskClass,
    mu1Candidate:b(f.mu1Candidate),mu1ApplyValid:b(f.mu1ApplyValid),mu1SyntaxValid:b(f.mu1SyntaxValid),mu1TestPass:n(f.mu1TestPass,24),mu1TestFail:n(f.mu1TestFail,24),mu1DiffBytes:n(f.mu1DiffBytes,40000),mu1Requirements:n(f.mu1Requirements,8),
    ecoCandidate:b(f.ecoCandidate),ecoApplyValid:b(f.ecoApplyValid),ecoSyntaxValid:b(f.ecoSyntaxValid),ecoTestPass:n(f.ecoTestPass,24),ecoTestFail:n(f.ecoTestFail,24),ecoDiffBytes:n(f.ecoDiffBytes,40000),ecoRequirements:n(f.ecoRequirements,8),
    available:[...q.available].filter(c=>(CANDIDATE_ARBITRATION_CHOICES as readonly string[]).includes(c))};
  return {kind:q.kind,taskClass,failureCount:n(f.failureCount,24),repairsUsed:n(f.repairsUsed,6),ecoAvailable:b(f.ecoAvailable),ecoFailureAssistUsed:b(f.ecoFailureAssistUsed),replanUsed:b(f.replanUsed),mutationsApplied:n(f.mutationsApplied,6),generationsUsed:n(f.generationsUsed,24),candidateAvailable:b(f.candidateAvailable),candidateReachableLater:b(f.candidateReachableLater),ecoLastSlot:b(f.ecoLastSlot),available:[...q.available].filter(c=>(FAILURE_RECOVERY_CHOICES as readonly string[]).includes(c))};
}
export function jevDeliberationBody(q:DeliberationQuestion) {
  const criteria=Object.fromEntries(Object.entries(CRITERIA[q.kind]).filter(([k])=>(q.available as readonly string[]).includes(k)));
  return {state:JSON.stringify(jevDeliberationState(q)),model:JEV_MODEL,questions:{[QUESTION_ID]:{type:'choice',instructions:'Coordinate the local MU-1 work order using only these structured facts. MU-1 owns every tool request, edit and the final answer; Host owns approval. Jev never writes code, mutates, or approves. Eco is advisory, at most two consultations per task, and at most one replan.',criteria}}};
}
/** Reuses the shared secure Jev transport; local vocabulary only, never provider savings choices. */
export class JevLocalDeliberationProvider implements LocalDeliberationDecisionProvider {
  readonly #options:JevProviderOptions;
  constructor(options:JevProviderOptions){this.#options={...options};}
  /** Explicit synthetic fixture compatibility; never reads process.env. */
  static fromEnv(env:NodeJS.ProcessEnv){const apiKey=env.TYPESAFE_API_KEY;return apiKey?.trim()?new JevLocalDeliberationProvider({apiKey}):null;}
  async choose(q:DeliberationQuestion,signal:AbortSignal){
    signal.throwIfAborted();
    const body=jevDeliberationBody(q);
    const raw=await jevAskChoice({...this.#options,signal},body,QUESTION_ID);
    signal.throwIfAborted();
    if(!(CLOSED[q.kind] as readonly string[]).includes(raw.choice)||!Object.hasOwn(body.questions[QUESTION_ID]!.criteria,raw.choice))throw Error('LOCAL_JEV_INVALID');
    return {choice:raw.choice,confidence:raw.confidence,latencyMs:raw.latencyMs};
  }
}
