import { CANDIDATE_ARBITRATION_CHOICES, FAILURE_RECOVERY_CHOICES, PLAN_ARBITRATION_CHOICES, STEP_PROGRESS_CHOICES, type CandidateArbitrationChoice, type CandidateArbitrationFacts, type CollaborationBudgetState, type DeliberationDecision, type DeliberationQuestion, type EcoEngineerKind, type FailureRecoveryChoice, type FailureRecoveryFacts, type LocalDeliberationDecisionProvider, type PlanArbitrationChoice, type PlanArbitrationFacts, type PlanPhase, type StepProgressChoice, type StepProgressFacts } from '../../muxboost/local-deliberation-contracts.js';
import { SavingsDecisionError } from '../savings-decision.js';

export const DELIBERATION_LIMITS = Object.freeze({ ecoTotal:2, ecoPerPhase:1, replans:1, jevTimeoutMs:1600, minConfidence:0.7, noProgressThreshold:2, maxEscalations:3, maxRepairs:3 });
/** Preserve the source of an advisory choice even when no Jev request succeeded. */
export function deliberationRecommendation(decision: { choice: string; fallbackUsed: boolean }): string {
  return `${decision.fallbackUsed ? 'Deterministic Host fallback' : 'Jev'} recommendation: ${decision.choice} (advisory; you own the adoption decision).`;
}
/** Hard collaboration budget: Eco ≤2 total, ≤1 per phase, one semantic replan, no recursion. */
export class CollaborationBudget {
  readonly state:CollaborationBudgetState;
  constructor(ecoMax:number){this.state={ecoMax:Math.max(0,Math.min(DELIBERATION_LIMITS.ecoTotal,Math.trunc(ecoMax))),ecoUsed:0,plan:0,step:0,failure:0,replanMax:1,replanUsed:0};}
  private key(kind:EcoEngineerKind){return kind==='PLAN'?'plan':kind==='STEP'?'step':'failure' as const;}
  canEco(kind:EcoEngineerKind){return this.state.ecoUsed<this.state.ecoMax&&this.state[this.key(kind)]<DELIBERATION_LIMITS.ecoPerPhase;}
  useEco(kind:EcoEngineerKind){if(!this.canEco(kind))throw Error('ECO_BUDGET_EXHAUSTED');this.state.ecoUsed++;this.state[this.key(kind)]++;}
  canReplan(){return this.state.replanUsed<this.state.replanMax;}
  useReplan(){if(!this.canReplan())throw Error('REPLAN_BUDGET_EXHAUSTED');this.state.replanUsed++;}
  snapshot():CollaborationBudgetState{return {...this.state};}
}
export function planAvailable(f:PlanArbitrationFacts):PlanArbitrationChoice[] {
  const out:PlanArbitrationChoice[]=[];
  if(f.mu1Valid)out.push('USE_MU1_PLAN');
  if(f.ecoValid)out.push('USE_ECO_PLAN');
  if(f.ecoActionability==='ACTIONABLE')out.push('MU1_REVISE_WITH_ECO_FEEDBACK');
  if(!f.mu1Valid&&!f.ecoValid)out.push('INSUFFICIENT_PLAN_STOP');
  return out;
}
/** Frozen deterministic fallback when Jev is unavailable, invalid, or below confidence. */
export function planFallback(f:PlanArbitrationFacts):PlanArbitrationChoice {
  if(f.mu1Valid&&!f.ecoValid)return 'USE_MU1_PLAN';
  if(f.ecoValid&&!f.mu1Valid)return 'USE_ECO_PLAN';
  if(f.mu1Valid&&f.ecoValid)return f.ecoCoverage>f.mu1Coverage?'USE_ECO_PLAN':'USE_MU1_PLAN';
  return 'INSUFFICIENT_PLAN_STOP';
}
/** The ONE authoritative Eco-slot reservation fact for the whole task (Recovery 05). When a
 * candidate round could still become reachable later and only the final Eco slot remains,
 * that slot is held for the objectively evaluated candidate generation. EVERY optional Eco
 * consumer (ECO_FAILURE_ASSIST, RUN_ECO_STEP_ASSIST, any equivalent post-plan assist) must
 * consult this helper — the conditions are never duplicated per-branch. The reservation never
 * blocks the candidate round's own Eco candidate, which spends the slot deliberately. */
export function ecoSlotReservedForCandidate(f:{candidateReachableLater:boolean;ecoLastSlot:boolean}):boolean {
  return f.candidateReachableLater&&f.ecoLastSlot;
}
/** Post-mutation no-progress trigger (Recovery 05): the agent cannot produce another effective
 * edit, so waiting for a later test failure could strand candidate collaboration forever.
 * Requires real evidence only — a real mutation, a real failed-test receipt, source movement or
 * a repair attempt since it, and >=2 consecutive non-advancing generations on the active
 * EDIT/REPAIR step. Never fires from prose, a single no-op, read-only work, or before evidence. */
export function candidateFromNoProgress(c:{reachableLater:boolean;stepPhase:PlanPhase;mutationsApplied:number;failedTests:number;sourceMovedSinceFailure:boolean;repairsUsed:number;consecutiveNoProgress:number;ecoSlotFree:boolean}):boolean {
  return c.reachableLater&&c.stepPhase==='EDIT'&&c.mutationsApplied>=1&&c.failedTests>=1
    &&(c.sourceMovedSinceFailure||c.repairsUsed>=1)&&c.consecutiveNoProgress>=2&&c.ecoSlotFree;
}
export function progressAvailable(f:StepProgressFacts,escalations:number):StepProgressChoice[] {
  if(escalations>=DELIBERATION_LIMITS.maxEscalations)return ['STOP'];
  const reserve=ecoSlotReservedForCandidate(f);
  return ['CONTINUE_WITH_STEP_REMINDER',...(f.ecoAvailable&&!f.ecoStepAssistUsed&&(f.stepPhase==='EDIT')&&!reserve?['RUN_ECO_STEP_ASSIST' as const]:[]),...(f.candidateAvailable?['CANDIDATE_PATCH' as const]:[]),...(!f.replanUsed?['REPLAN_ONCE' as const]:[]),'STOP'];
}
export function progressFallback(f:StepProgressFacts,escalations:number):StepProgressChoice {
  const a=progressAvailable(f,escalations);
  // A stalled mutation step with failed-test evidence is exactly what the candidate mechanism
  // exists for; it outranks another reminder or consult once it is genuinely available.
  if(a.includes('CANDIDATE_PATCH'))return 'CANDIDATE_PATCH';
  if(a.includes('RUN_ECO_STEP_ASSIST'))return 'RUN_ECO_STEP_ASSIST';
  if(escalations===0)return 'CONTINUE_WITH_STEP_REMINDER';
  if(a.includes('REPLAN_ONCE'))return 'REPLAN_ONCE';
  return a.includes('CONTINUE_WITH_STEP_REMINDER')&&escalations<DELIBERATION_LIMITS.maxEscalations-1?'CONTINUE_WITH_STEP_REMINDER':'STOP';
}
export function failureAvailable(f:FailureRecoveryFacts):FailureRecoveryChoice[] {
  if(f.repairsUsed>=DELIBERATION_LIMITS.maxRepairs)return ['STOP'];
  // Eco slot reservation: when a candidate round could still become reachable later and this
  // consult is the last remaining Eco slot, ordinary failure assist is not offered — the slot
  // is preserved for the objectively evaluated candidate generation. Once the round is
  // impossible (already used, disabled, non-mutating, stopping), assist behaves normally.
  const reserve=ecoSlotReservedForCandidate(f);
  return ['MU1_REPAIR_FROM_TEST_FACTS',...(f.ecoAvailable&&!f.ecoFailureAssistUsed&&!reserve?['ECO_FAILURE_ASSIST' as const]:[]),...(f.candidateAvailable?['CANDIDATE_PATCH' as const]:[]),...(!f.replanUsed?['REPLAN_ONCE' as const]:[]),'STOP'];
}
export function failureFallback(f:FailureRecoveryFacts):FailureRecoveryChoice {
  const a=failureAvailable(f);
  // Candidate collaboration is the designed mechanism once ordinary bounded repair has not converged.
  if(a.includes('CANDIDATE_PATCH'))return 'CANDIDATE_PATCH';
  if(a.includes('ECO_FAILURE_ASSIST'))return 'ECO_FAILURE_ASSIST';
  if(a.includes('MU1_REPAIR_FROM_TEST_FACTS'))return 'MU1_REPAIR_FROM_TEST_FACTS';
  return 'STOP';
}
/** A candidate "passes" only when it applied, compiled, and ran every public test clean. */
const candidatePassed=(valid:boolean,apply:boolean,syntax:boolean,pass:number,fail:number)=>valid&&apply&&syntax&&fail===0&&pass>0;
export function candidateArbitrationAvailable(f:CandidateArbitrationFacts):CandidateArbitrationChoice[] {
  const mu1=candidatePassed(f.mu1Candidate,f.mu1ApplyValid,f.mu1SyntaxValid,f.mu1TestPass,f.mu1TestFail);
  const eco=candidatePassed(f.ecoCandidate,f.ecoApplyValid,f.ecoSyntaxValid,f.ecoTestPass,f.ecoTestFail);
  if(mu1&&eco)return ['USE_MU1_CANDIDATE','USE_ECO_CANDIDATE','MU1_REVISE','STOP'];
  if(mu1)return ['USE_MU1_CANDIDATE'];
  if(eco)return ['USE_ECO_CANDIDATE'];
  return ['MU1_REVISE','STOP'];
}
/** Deterministic ordering: public-test results outrank any subjective preference. */
export function candidateArbitrationFallback(f:CandidateArbitrationFacts):CandidateArbitrationChoice {
  const mu1=candidatePassed(f.mu1Candidate,f.mu1ApplyValid,f.mu1SyntaxValid,f.mu1TestPass,f.mu1TestFail);
  const eco=candidatePassed(f.ecoCandidate,f.ecoApplyValid,f.ecoSyntaxValid,f.ecoTestPass,f.ecoTestFail);
  if(mu1)return 'USE_MU1_CANDIDATE';
  if(eco)return 'USE_ECO_CANDIDATE';
  return 'MU1_REVISE';
}
const CLOSED:Record<DeliberationQuestion['kind'],readonly string[]>={PLAN_ARBITRATION:PLAN_ARBITRATION_CHOICES,STEP_PROGRESS:STEP_PROGRESS_CHOICES,FAILURE_RECOVERY:FAILURE_RECOVERY_CHOICES,CANDIDATE_ARBITRATION:CANDIDATE_ARBITRATION_CHOICES};
/** Secure Jev decision with a frozen fallback. The choice must be closed AND Host-available. */
export async function resolveDeliberation<C extends string>(provider:LocalDeliberationDecisionProvider|null,question:DeliberationQuestion,fallback:C,signal:AbortSignal,current:()=>boolean):Promise<DeliberationDecision<C>> {
  const check=()=>{signal.throwIfAborted();if(!current())throw Error('LOCAL_AMPLIFICATION_STALE');};check();
  const base={kind:question.kind,choice:fallback,confidence:null,fallbackUsed:true,latencyMs:0};
  if(!provider)return {...base,reasonCode:'JEV_UNAVAILABLE'};
  if(question.available.length===1)return {...base,choice:question.available[0] as C,reasonCode:'SINGLE_AVAILABLE_CHOICE'};
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),DELIBERATION_LIMITS.jevTimeoutMs),combined=AbortSignal.any([signal,ctl.signal]);
  let abort:()=>void=()=>{};const started=Date.now();
  try{
    const raw=await Promise.race([provider.choose(question,combined),new Promise<never>((_,reject)=>{abort=()=>reject(Error('JEV_TIMEOUT_OR_STOP'));combined.addEventListener('abort',abort,{once:true});if(combined.aborted)abort();})]);check();
    if(!CLOSED[question.kind].includes(raw.choice)||!(question.available as readonly string[]).includes(raw.choice))return {...base,reasonCode:'JEV_INVALID',latencyMs:raw.latencyMs};
    if(typeof raw.confidence!=='number'||!Number.isFinite(raw.confidence)||raw.confidence<DELIBERATION_LIMITS.minConfidence||raw.confidence>1)return {...base,confidence:raw.confidence,reasonCode:'JEV_LOW_CONFIDENCE',latencyMs:raw.latencyMs};
    return {kind:question.kind,choice:raw.choice as C,confidence:raw.confidence,fallbackUsed:false,reasonCode:'JEV_DECISION',latencyMs:raw.latencyMs};
  }catch(error){check();return {...base,reasonCode:error instanceof SavingsDecisionError?`JEV_${error.reason.replaceAll('-','_').toUpperCase()}`:'JEV_TIMEOUT_OR_INVALID',latencyMs:Date.now()-started};}
  finally{clearTimeout(timer);combined.removeEventListener('abort',abort);ctl.abort();}
}
