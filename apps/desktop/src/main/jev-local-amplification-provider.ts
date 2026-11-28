import { MU1_TASK_CLASSES, type LocalAmplificationDecisionInput, type LocalAmplificationDecisionProvider, type LocalAmplificationDecisionResult } from '../muxboost/local-amplification-contracts.js';
import { beltFor, fallbackDecision } from './muxboost/local-amplification-policy.js';
import { jevAskChoice, JEV_MODEL, type JevProviderOptions } from './jev-savings-provider.js';

export function jevAmplificationBody(input:LocalAmplificationDecisionInput) {
  const state=JSON.stringify({phase:input.phase,taskClass:input.taskClass,complexity:input.complexity,projectAttached:input.projectAttached,language:input.language,mutationRequested:input.mutationRequested,testsRequested:input.testsRequested,ecoAvailable:input.ecoAvailable,consultsUsed:Math.min(2,input.consultsUsed),failureCount:Math.min(24,input.failureCount),...(input.progressState==='NO_PROGRESS'?{progressState:'NO_PROGRESS'}:{})});
  const criteria:Record<string,string>={};
  if(input.phase==='PRE_TASK')for(const cls of MU1_TASK_CLASSES)for(const mode of ['SOLO','PLAN','RECOVERY'])criteria[`${cls}_${mode}`]=`${cls} task; Host belt ${beltFor(cls)}. ${mode==='SOLO'?'Skip Eco, zero consultations.':mode==='PLAN'?'Consult Eco once for the plan, reserve one consultation for a failure.':'Skip planning consultation, reserve one failure consultation.'}`;
  else if(input.phase==='FAILURE')Object.assign(criteria,{MU1_RETRY_WITH_HOST_FACTS:'One bounded MU-1 repair using Host failures is sufficient.',RUN_ECO_FAILURE_CONSULT:'One local Eco root-cause consultation would help before a bounded MU-1 repair.',STOP_AND_REPORT:'Stop further tools and report current facts; further collaboration is not justified.'});
  else Object.assign(criteria,{DENY:'Question is unnecessary; continue MU-1.',ALLOW_ECO:'A bounded local second opinion is useful.',STOP_COLLABORATION:'Stop all further consultations.'});
  return {state,model:JEV_MODEL,questions:{local_amplification:{type:'choice',instructions:'Select one local orchestration policy using only these structured facts. MU-1 owns code and final response. Jev never writes code or authorizes tools. Use Eco selectively; total maximum two consultations.',criteria}}};
}
export class JevLocalAmplificationProvider implements LocalAmplificationDecisionProvider {
  readonly #options:JevProviderOptions;
  constructor(options:JevProviderOptions){this.#options={...options};}
  /** Explicit synthetic fixture compatibility; never reads process.env. */
  static fromEnv(env:NodeJS.ProcessEnv){const apiKey=env.TYPESAFE_API_KEY;return apiKey?.trim()?new JevLocalAmplificationProvider({apiKey}):null;}
  async decide(input:LocalAmplificationDecisionInput,signal:AbortSignal):Promise<LocalAmplificationDecisionResult>{
    signal.throwIfAborted();
    const raw=await jevAskChoice({...this.#options,signal},jevAmplificationBody(input),'local_amplification');
    signal.throwIfAborted();
    const body=jevAmplificationBody(input);
    if(!Object.hasOwn(body.questions.local_amplification.criteria,raw.choice))throw Error('LOCAL_JEV_INVALID');
    const result=fallbackDecision(input);result.fallbackUsed=false;result.reasonCode=raw.choice;result.confidence=raw.confidence;result.latencyMs=raw.latencyMs;result.inputTokens=raw.inputTokens;result.outputTokens=raw.outputTokens;
    if(input.phase==='PRE_TASK'){
      const cls=MU1_TASK_CLASSES.find(c=>raw.choice.startsWith(c+'_'))!;
      result.taskClass=cls;result.toolBelt=beltFor(cls);
      result.ecoPlanningConsult=raw.choice.endsWith('_PLAN')?'RUN':'SKIP';
      result.ecoConsultBudget=raw.choice.endsWith('_PLAN')?2:raw.choice.endsWith('_RECOVERY')?1:0;
      result.researchNeed=cls==='RESEARCH'?'REQUIRED_IF_AVAILABLE':'NONE';
    }else result.recovery=raw.choice as LocalAmplificationDecisionResult['recovery'];
    return result;
  }
}
