/** Local MU-1 policy only; never a provider helper or savings contract. */
export const MU1_TASK_CLASSES = ['GENERAL','CODE_READ','CODE_TRACE','PYTHON_BUILD','JS_TS_BUILD','TEST_REPAIR','DATA_JSON','DATA_SQLITE','RESEARCH','OTHER_SAFE'] as const;
export type Mu1TaskClass = typeof MU1_TASK_CLASSES[number];
export type Mu1ToolBelt = 'GENERAL_SAFE'|'READ_TRACE'|'PYTHON_BUILD'|'JS_TS_BUILD'|'TEST_REPAIR'|'DATA_JSON'|'DATA_SQLITE'|'RESEARCH_READONLY'|'ALL_SAFE_LOCAL';
export interface Mu1AmplificationSettings { enabled:boolean; router:'jev'; maxEcoConsults:0|1|2; research:'auto'|'off' }
export interface LocalAmplificationDecisionInput {
  phase:'PRE_TASK'|'FAILURE'|'QUESTION'; taskClass:Mu1TaskClass;
  complexity:'LOW'|'MEDIUM'|'HIGH'; projectAttached:boolean;
  language:'python'|'js_ts'|'other'; mutationRequested:boolean; testsRequested:boolean;
  ecoAvailable:boolean; consultsUsed:number; failureCount:number;
  progressState?:'NO_PROGRESS';
}
export type RecoveryRoute = 'MU1_RETRY_WITH_HOST_FACTS'|'RUN_ECO_FAILURE_CONSULT'|'STOP_AND_REPORT'|'ALLOW_ECO'|'DENY'|'STOP_COLLABORATION';
export interface LocalAmplificationDecisionResult {
  taskClass:Mu1TaskClass; complexity:'LOW'|'MEDIUM'|'HIGH'; toolBelt:Mu1ToolBelt;
  ecoPlanningConsult:'SKIP'|'RUN'; ecoConsultBudget:0|1|2;
  researchNeed:'NONE'|'OPTIONAL'|'REQUIRED_IF_AVAILABLE'; recovery?:RecoveryRoute;
  confidence:number|null; reasonCode:string; fallbackUsed:boolean;
  latencyMs:number; inputTokens:number|null; outputTokens:number|null;
}
export interface LocalAmplificationDecisionProvider { decide(input:LocalAmplificationDecisionInput,signal:AbortSignal):Promise<LocalAmplificationDecisionResult> }
export interface EcoCollaborationRequest {
  phase:'PLAN'|'FAILURE'|'QUESTION'; requirement:string; projectContext:string;
  proposedPlan:string; constraints:string; diffSummary:string; failures:string; verifierFindings:string;
}
export interface EcoCollaborationResult {
  status:'ADVICE'|'NO_ADVICE'|'MALFORMED'|'TIMEOUT'; confidence:number;
  missedRequirements?:string[]; logicRisks?:string[]; recommendedSteps?:string[];
  likelyRootCause?:string; evidence?:string[]; repairSteps?:string[];
}
