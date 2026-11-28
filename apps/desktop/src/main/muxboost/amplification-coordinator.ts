import type { LocalAmplificationDecisionProvider, LocalAmplificationDecisionInput, LocalAmplificationDecisionResult, EcoCollaborationRequest, EcoCollaborationResult, Mu1AmplificationSettings, Mu1ToolBelt } from '../../muxboost/local-amplification-contracts.js';
import { amplificationInput, resolveAmplificationDecision } from './local-amplification-policy.js';
export class Mu1AmplificationCoordinator {
  phase='PRE_TASK'; consults=0; planConsults=0; failureConsults=0; questionConsults=0; recoveryUsed=false; stopped=false;
  decision?:LocalAmplificationDecisionResult;
  private input:LocalAmplificationDecisionInput;
  readonly records:unknown[]=[];
  constructor(readonly settings:Mu1AmplificationSettings,readonly provider:LocalAmplificationDecisionProvider|null,task:string,files:readonly string[],readonly signal:AbortSignal,readonly current:()=>boolean,readonly eco:(r:EcoCollaborationRequest)=>Promise<EcoCollaborationResult>,readonly oracle?:Mu1ToolBelt){
    this.input=amplificationInput(task,files,settings.maxEcoConsults>0);
  }
  check(){this.signal.throwIfAborted();if(!this.current())throw Error('LOCAL_AMPLIFICATION_STALE');}
  async route(){this.check();this.decision=await resolveAmplificationDecision(this.oracle?null:this.provider,this.input,this.signal,this.current);if(this.oracle)this.decision={...this.decision,toolBelt:this.oracle,ecoConsultBudget:0,ecoPlanningConsult:'SKIP',reasonCode:'ORACLE_DIAGNOSTIC'};this.check();this.phase='MU1_PLAN';this.records.push({kind:'route',...this.decision});return this.decision;}
  private async consult(request:EcoCollaborationRequest){
    this.check();const max=Math.min(this.settings.maxEcoConsults,this.decision?.ecoConsultBudget??0,2);
    if(this.stopped||this.consults>=max||(request.phase==='PLAN'&&this.planConsults)||(request.phase==='FAILURE'&&this.failureConsults)||(request.phase==='QUESTION'&&this.questionConsults))return null;
    this.consults++;if(request.phase==='PLAN')this.planConsults++;else if(request.phase==='FAILURE')this.failureConsults++;else this.questionConsults++;
    this.phase=request.phase+'_ECO';const started=Date.now();const result=await this.eco(request);this.check();this.records.push({kind:'eco',phase:request.phase,result,latencyMs:Date.now()-started});this.phase='IMPLEMENT';return result;
  }
  async plan(request:EcoCollaborationRequest){this.check();if(this.decision?.ecoPlanningConsult!=='RUN')return null;return this.consult({...request,phase:'PLAN'});}
  async recovery(request:EcoCollaborationRequest,failureCount:number,noProgress=false){
    this.check();if(this.recoveryUsed)return {stop:true,advice:null};this.recoveryUsed=true;
    const result=await resolveAmplificationDecision(this.oracle?null:this.provider,{...this.input,phase:'FAILURE',consultsUsed:this.consults,failureCount,...(noProgress?{progressState:'NO_PROGRESS' as const}:{})},this.signal,this.current);this.check();this.records.push({kind:'recovery',...(noProgress?{progressState:'NO_PROGRESS'}:{}),...result});
    if(this.decision&&!this.oracle)this.decision.ecoConsultBudget=Math.min(this.settings.maxEcoConsults,Math.max(this.decision.ecoConsultBudget,result.ecoConsultBudget)) as 0|1|2;
    if(result.recovery==='STOP_AND_REPORT'){this.stopped=true;this.phase='FINAL';return {stop:true,advice:null};}
    return {stop:false,advice:result.recovery==='RUN_ECO_FAILURE_CONSULT'?await this.consult({...request,phase:'FAILURE'}):null};
  }
  async question(request:EcoCollaborationRequest){
    this.check();if(this.stopped||this.questionConsults||this.consults>=Math.min(this.settings.maxEcoConsults,this.decision?.ecoConsultBudget??0))return null;
    // One question decision per task, including DENY. No Jev call loop.
    if(this.records.some((r:any)=>r.kind==='question'))return null;
    const result=await resolveAmplificationDecision(this.provider,{...this.input,phase:'QUESTION',consultsUsed:this.consults},this.signal,this.current);this.check();this.records.push({kind:'question',...result});
    if(result.recovery==='STOP_COLLABORATION')this.stopped=true;
    return result.recovery==='ALLOW_ECO'?this.consult({...request,phase:'QUESTION'}):null;
  }
}
