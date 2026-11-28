/** Local MU-1 deliberate planning only; never a provider, savings, or execution contract. */
import type { Mu1TaskClass } from './local-amplification-contracts.js';

export const PLAN_PHASES = ['READ','EDIT','TEST','VERIFY'] as const;
export type PlanPhase = typeof PLAN_PHASES[number];
export interface PlanRequirement { id:string; requirement:string; evidenceSource:string }
export interface PlanStep { id:string; phase:PlanPhase; targetFile?:string; objective:string; doneWhen:string }
/** Structured MU-1 plan candidate. Contains no tool names, code, or authority. */
export interface LocalPlanCandidate {
  version:1; taskSummary:string; requirements:PlanRequirement[]; targetFiles:string[];
  steps:PlanStep[]; risks:string[]; firstExecutionStepId:string; confidence:number;
}
export interface EcoPlanStep { phase:PlanPhase; targetFile:string; objective:string }
export interface EcoPlanAdvice {
  status:'ACTIONABLE'|'CANNOT_HELP'; requirementsMissed:string[]; implementationStrategy:string[];
  targetFiles:string[]; recommendedSteps:EcoPlanStep[]; firstConcreteStep:string;
  boundedPseudocode:string; risks:string[]; confidence:number; cannotHelpReason:string;
}
export interface EcoStepAssist { status:'ACTIONABLE'|'CANNOT_HELP'; objective:string; suggestedApproach:string[]; boundedExample:string; checks:string[]; confidence:number }
export interface EcoFailureAssist { status:'ACTIONABLE'|'CANNOT_HELP'; likelyRootCause:string; repairSteps:string[]; boundedExample:string; testsToRun:string[]; confidence:number }
export type EcoEngineerKind = 'PLAN'|'STEP'|'FAILURE';
export type EcoEngineerResult<T> = { status:'OK'; value:T } | { status:'MALFORMED'|'TIMEOUT' };
/** Telemetry only. NONE means Eco answered but gave no concrete, usable step. */
export type EcoActionability = 'ACTIONABLE'|'NONE'|'MALFORMED'|'TIMEOUT'|'NOT_RUN';

export const PLAN_ARBITRATION_CHOICES = ['USE_MU1_PLAN','USE_ECO_PLAN','MU1_REVISE_WITH_ECO_FEEDBACK','INSUFFICIENT_PLAN_STOP'] as const;
export const STEP_PROGRESS_CHOICES = ['CONTINUE_WITH_STEP_REMINDER','RUN_ECO_STEP_ASSIST','CANDIDATE_PATCH','REPLAN_ONCE','STOP'] as const;
export const FAILURE_RECOVERY_CHOICES = ['MU1_REPAIR_FROM_TEST_FACTS','ECO_FAILURE_ASSIST','CANDIDATE_PATCH','REPLAN_ONCE','STOP'] as const;
export const CANDIDATE_ARBITRATION_CHOICES = ['USE_MU1_CANDIDATE','USE_ECO_CANDIDATE','MU1_REVISE','STOP'] as const;
export type PlanArbitrationChoice = typeof PLAN_ARBITRATION_CHOICES[number];
export type StepProgressChoice = typeof STEP_PROGRESS_CHOICES[number];
export type FailureRecoveryChoice = typeof FAILURE_RECOVERY_CHOICES[number];
export type CandidateArbitrationChoice = typeof CANDIDATE_ARBITRATION_CHOICES[number];

/** One bounded immutable edit intent inside a candidate patch. Host-normalized EXACT_REPLACE form. */
export interface CandidateEdit { relativePath:string; expectedOldText:string; replacementText:string }
/** A bounded candidate patch. Constructed and frozen by Host; carries no mutation authority. */
export interface CandidatePatch {
  id:string; author:'MU1'|'ECO'; targetFiles:string[]; baseFileHashes:string[];
  patchType:'EXACT_REPLACE'|'APPLY_PATCH'; patchPayload:CandidateEdit[];
  requirementIds:string[]; rationaleSummary:string; sizeBytes:number;
}
/** Deterministic Host evaluation of one candidate inside a disposable scratch copy. */
export interface CandidateEvaluation {
  candidateId:string; author:'MU1'|'ECO'; applyValid:boolean; applyError?:string;
  syntaxValid:boolean; testPassCount:number; testFailCount:number; exitCode:number|null;
  changedFiles:string[]; diffBytes:number; testSummary:string; scratchRetained:string|null;
}

/** Closed structured facts only: counts, booleans and enums. No request, paths, source, plan text or errors. */
export interface PlanArbitrationFacts {
  taskClass:Mu1TaskClass; anchorCount:number;
  mu1Valid:boolean; mu1Coverage:number; mu1Steps:number; mu1HasEdit:boolean; mu1HasTest:boolean; mu1Confidence:number;
  ecoValid:boolean; ecoActionability:EcoActionability; ecoCoverage:number; ecoSteps:number; ecoHasEdit:boolean; ecoHasTest:boolean; ecoConfidence:number;
}
export interface StepProgressFacts {
  taskClass:Mu1TaskClass; stepPhase:PlanPhase; stepIndex:number; stepCount:number; noProgressCount:number;
  ecoAvailable:boolean; ecoStepAssistUsed:boolean; replanUsed:boolean; mutationsApplied:number; generationsUsed:number;
  /** Post-mutation no-progress trigger: all live conditions met right now (mutation + failed-test
   *  receipt + source moved or repair attempted + >=2 consecutive stalls + Eco slot + EDIT step). */
  candidateAvailable:boolean;
  /** Static preconditions only: could a candidate round still become valid later in this task. */
  candidateReachableLater:boolean;
  /** Spending one more Eco consult here would exhaust the task's Eco budget entirely. */
  ecoLastSlot:boolean;
}
export interface FailureRecoveryFacts {
  taskClass:Mu1TaskClass; failureCount:number; repairsUsed:number; ecoAvailable:boolean; ecoFailureAssistUsed:boolean;
  replanUsed:boolean; mutationsApplied:number; generationsUsed:number;
  /** All live trigger conditions met right now (mutation + failed repair + Eco slot + action path). */
  candidateAvailable:boolean;
  /** Static preconditions only: could a candidate round still become valid later in this task. */
  candidateReachableLater:boolean;
  /** Spending one more Eco consult here would exhaust the task's Eco budget entirely. */
  ecoLastSlot:boolean;
}
/** Bounded metadata only for candidate arbitration. Never patch text, source, or test output. */
export interface CandidateArbitrationFacts {
  taskClass:Mu1TaskClass;
  mu1Candidate:boolean; mu1ApplyValid:boolean; mu1SyntaxValid:boolean; mu1TestPass:number; mu1TestFail:number; mu1DiffBytes:number; mu1Requirements:number;
  ecoCandidate:boolean; ecoApplyValid:boolean; ecoSyntaxValid:boolean; ecoTestPass:number; ecoTestFail:number; ecoDiffBytes:number; ecoRequirements:number;
}
export type DeliberationQuestion =
  | { kind:'PLAN_ARBITRATION'; facts:PlanArbitrationFacts; available:readonly PlanArbitrationChoice[] }
  | { kind:'STEP_PROGRESS'; facts:StepProgressFacts; available:readonly StepProgressChoice[] }
  | { kind:'FAILURE_RECOVERY'; facts:FailureRecoveryFacts; available:readonly FailureRecoveryChoice[] }
  | { kind:'CANDIDATE_ARBITRATION'; facts:CandidateArbitrationFacts; available:readonly CandidateArbitrationChoice[] };
export interface DeliberationDecision<C extends string> {
  kind:DeliberationQuestion['kind']; choice:C; confidence:number|null; fallbackUsed:boolean; reasonCode:string; latencyMs:number;
}
/** Jev coordinates only: one closed choice. Never writes code, mutates, or approves. */
export interface LocalDeliberationDecisionProvider {
  choose(question:DeliberationQuestion, signal:AbortSignal):Promise<{ choice:string; confidence:number|null; latencyMs:number }>;
}

export interface CollaborationBudgetState { ecoMax:number; ecoUsed:number; plan:number; step:number; failure:number; replanMax:1; replanUsed:number }
/** Frozen for one execution generation. Visible to MU-1; not a user message, not executable, not authority. */
export interface LocalWorkOrder {
  version:1; generation:number; source:'MU1'|'ECO'|'MU1_REVISED'; taskClass:Mu1TaskClass;
  requirements:readonly Readonly<PlanRequirement>[]; steps:readonly Readonly<PlanStep>[]; currentStep:number;
  verificationTargets:readonly string[]; sourceHashes:readonly Readonly<{ path:string; hash:string }>[];
  collaborationBudget:Readonly<CollaborationBudgetState>; ecoFeedback:string;
}
