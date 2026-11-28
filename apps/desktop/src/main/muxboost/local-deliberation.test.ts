import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { RepoTools } from './tools.js';
import { MuxBoostLocalActionAuthority } from './local-action-authority.js';
import { buildTaskBrief, renderTaskBrief, rereadDecision, publicTestNames, BRIEF_TARGET_MAX_BYTES, anchorCoverage } from './local-task-brief.js';
import { parsePlanCandidate, planContext, planCandidateSchema, ecoPlanCandidate, freezeWorkOrder, withCandidateTestStep, withRepairSteps, PLAN_LIMITS } from './local-plan.js';
import { parseEcoEngineer, ecoActionability, ecoEngineerSchema, consultEcoEngineer, boundedEcoEngineerPacket, ECO_ENGINEER_LIMITS } from './eco-engineer.js';
import { CollaborationBudget, candidateArbitrationAvailable, candidateArbitrationFallback, candidateFromNoProgress, ecoSlotReservedForCandidate, planFallback, planAvailable, progressAvailable, progressFallback, failureAvailable, failureFallback, resolveDeliberation, DELIBERATION_LIMITS } from './local-deliberation-policy.js';
import { applyExactReplace, buildCandidatePatch, buildFailureCapsule, candidatePatchSchema, evaluateCandidatePatch, failedTestSnippets, parseCandidateOutput, CANDIDATE_LIMITS } from './local-candidate-patch.js';
import { shaText } from './owned-paths.js';
import { stepToolDefinitions, STEP_NATIVE_TOOLS, WorkOrderExecutor, WorkOrderProgress, EXECUTION_LIMITS, unittestFacts, failingTestNames } from './work-order-executor.js';
import { deliberateFlow, deliberationEligible } from './deliberate-flow.js';
import { jevDeliberationBody, JevLocalDeliberationProvider } from '../jev-local-deliberation-provider.js';
import { fallbackDecision, amplificationInput } from './local-amplification-policy.js';
import type { PlanArbitrationFacts, CandidateArbitrationFacts, EcoPlanAdvice, LocalDeliberationDecisionProvider } from '../../muxboost/local-deliberation-contracts.js';

const signal=()=>new AbortController().signal;
const README='# Pricing\nImplement `total_cost(quantity)` in calc.py.\n- negative quantities raise `ValueError`\n- zero costs 0\n- first unit costs 7, each additional unit costs 3\n';
const CALC='def total_cost(quantity):\n    raise NotImplementedError\n';
const TESTS='import unittest\nfrom calc import total_cost\nclass CostTest(unittest.TestCase):\n    def test_negative(self):\n        with self.assertRaises(ValueError):\n            total_cost(-1)\n    def test_zero(self):\n        self.assertEqual(total_cost(0), 0)\n    def test_multiple(self):\n        self.assertEqual(total_cost(3), 13)\n';
function fixture(extra:Record<string,string>={}){
  const root=mkdtempSync(join(homedir(),'muxcode-deliberate-test-'));
  const put=(p:string,t:string)=>writeFileSync(join(root,p),t);
  put('README.md',README);put('calc.py',CALC);put('test_calc.py',TESTS);for(const [p,t] of Object.entries(extra))put(p,t);
  const tools=new RepoTools({} as any,async()=>root);tools.list=async()=>({files:readdirSync(root).filter(p=>!p.startsWith('__')),truncated:false});
  return {root,tools,put,close:()=>rmSync(root,{recursive:true,force:true})};
}
const TASK='Implement the Python task described in README.md and run the tests.';
const plan=(o:Record<string,unknown>={})=>({taskSummary:'Implement total_cost.',requirements:[{id:'R1',requirement:'Negative raises ValueError',evidenceSource:'README.md'},{id:'R2',requirement:'Zero costs 0',evidenceSource:'README.md'},{id:'R3',requirement:'7 then 3 per unit',evidenceSource:'README.md'}],targetFiles:['calc.py'],steps:[{id:'S1',phase:'EDIT',targetFile:'calc.py',objective:'Implement total_cost',doneWhen:'edit applied'},{id:'S2',phase:'TEST',targetFile:'',objective:'Run tests',doneWhen:'tests pass'}],risks:[],firstExecutionStepId:'S1',confidence:0.8,...o});
const ecoPlan=(o:Partial<EcoPlanAdvice>={}):EcoPlanAdvice=>({status:'ACTIONABLE',requirementsMissed:['Negative raises ValueError'],implementationStrategy:['Guard negatives, return 0 for zero, else 7+3*(q-1)'],targetFiles:['calc.py'],recommendedSteps:[{phase:'EDIT',targetFile:'calc.py',objective:'Implement total_cost with guards'},{phase:'TEST',targetFile:'',objective:'Run tests'}],firstConcreteStep:'Replace the raise line in total_cost',boundedPseudocode:'if q<0: raise ValueError\nif q==0: return 0\nreturn 7+3*(q-1)',risks:[],confidence:0.7,cannotHelpReason:'',...o});
const call=(name:string,args:unknown,id='call_1')=>({role:'assistant',content:'',tool_calls:[{type:'function',id,function:{name,arguments:JSON.stringify(args)}}]});
const IMPL='def total_cost(quantity):\n    if quantity < 0:\n        raise ValueError("negative")\n    if quantity == 0:\n        return 0\n    return 7 + 3 * (quantity - 1)\n';
const edit=(from=CALC,to=IMPL)=>call('replace_text',{relativePath:'calc.py',expectedOldText:from,replacementText:to,reason:'Implement per README'});

// TASK BRIEF
test('task brief includes complete small public spec exactly once, separated sections, runtime facts',async()=>{
  const f=fixture();try{const b=await buildTaskBrief(f.tools,'p',TASK,'PYTHON_BUILD',signal(),()=>true);
    assert.deepEqual(b.specification.map(s=>[s.path,s.complete,s.text]),[['README.md',true,README]]);assert.deepEqual(b.targetSource.map(s=>s.path),['calc.py']);assert.deepEqual(b.publicTests[0]!.names,['CostTest.test_negative','CostTest.test_zero','CostTest.test_multiple']);
    const r=renderTaskBrief(b);assert.equal(r.text.split(README.trimEnd()).length,2);for(const h of ['SPECIFICATION','TARGET SOURCE','PUBLIC TEST SURFACE','RUNTIME FACTS'])assert.ok(r.text.includes(h));assert.ok(!r.text.includes('assertEqual'));assert.ok(r.full.has('README.md@'+b.specification[0]!.hash));assert.equal(b.publicTestStatus,'NOT_COLLECTED');
  }finally{f.close();}
});
test('task brief bounds target skeleton and excludes hidden/private/reference/secret content',async()=>{
  const f=fixture({'hidden_tests.py':'SECRET_HIDDEN','private_ref.md':'PRIVATE','reference_solution.py':'REFERENCE','big.py':'x = 1\n'.repeat(4000),'creds.py':'password = "hunter2hunter2"\n'});
  try{const b=await buildTaskBrief(f.tools,'p','Implement big.py, calc.py, creds.py and hidden_tests.py using private_ref.md',  'PYTHON_BUILD',signal(),()=>true);const json=JSON.stringify(b);
    for(const s of ['SECRET_HIDDEN','PRIVATE','REFERENCE','hunter2'])assert.ok(!json.includes(s),s);
    assert.ok(b.targetSource.reduce((n,s)=>n+Buffer.byteLength(s.text),0)<=BRIEF_TARGET_MAX_BYTES);assert.equal(b.targetSource.find(s=>s.path==='big.py')!.complete,false);assert.ok(b.truncated);
  }finally{f.close();}
});
test('task brief source-hash invalidation: fresh reads after change',async()=>{
  const f=fixture();try{const a=await buildTaskBrief(f.tools,'p',TASK,'PYTHON_BUILD',signal(),()=>true);f.put('calc.py',IMPL);const b=await buildTaskBrief(f.tools,'p',TASK,'PYTHON_BUILD',signal(),()=>true);
    assert.notEqual(a.targetSource[0]!.hash,b.targetSource[0]!.hash);assert.equal(b.targetSource[0]!.text,IMPL);await assert.rejects(buildTaskBrief(f.tools,'p',TASK,'PYTHON_BUILD',signal(),()=>false),/STALE/);
  }finally{f.close();}
});
test('public test surface keeps names only',()=>assert.deepEqual(publicTestNames(TESTS),['CostTest.test_negative','CostTest.test_zero','CostTest.test_multiple']));

// PLAN PARSER
const ctx=()=>({files:new Set(['README.md','calc.py','test_calc.py']),editable:new Set(['calc.py']),mutating:true,testsAvailable:true});
test('valid MU-1 plan parses; missing final TEST is deterministically appended',()=>{
  const p=parsePlanCandidate(plan(),ctx());assert.ok(p.valid);if(p.valid){assert.equal(p.plan.version,1);assert.deepEqual(p.normalized,[]);}
  const q=parsePlanCandidate(plan({steps:[{id:'S1',phase:'READ',targetFile:'README.md',objective:'Read spec',doneWhen:'read'},{id:'S2',phase:'EDIT',targetFile:'calc.py',objective:'Implement',doneWhen:'edited'}]}),ctx());
  assert.ok(q.valid);if(q.valid){assert.deepEqual(q.plan.steps.map(s=>s.phase),['READ','EDIT','TEST']);assert.deepEqual(q.normalized,['APPENDED_TEST_STEP']);}
});
for(const [name,value,reason] of [
  ['malformed',null,'PLAN_SHAPE'],['extra tool field',{...plan(),tool:'replace_text'},'PLAN_SHAPE'],['too few requirements',plan({requirements:plan().requirements.slice(0,2)}),'REQUIREMENT_COUNT'],
  ['too many steps',plan({steps:Array.from({length:9},(_,i)=>({id:'S'+(i%8+1),phase:'EDIT',targetFile:'calc.py',objective:'x',doneWhen:'y'}))}),'STEP_COUNT'],
  ['edit on spec',plan({steps:[{id:'S1',phase:'EDIT',targetFile:'README.md',objective:'x',doneWhen:'y'},{id:'S2',phase:'TEST',targetFile:'',objective:'t',doneWhen:'t'}]}),'EDIT_TARGET_NOT_EDITABLE'],
  ['unknown file',plan({targetFiles:['../x.py']}),'TARGET_FILES'],['no edit step',plan({steps:[{id:'S1',phase:'READ',targetFile:'calc.py',objective:'x',doneWhen:'y'},{id:'S2',phase:'TEST',targetFile:'',objective:'t',doneWhen:'t'}]}),'NO_EDIT_STEP'],
  ['bad first step',plan({firstExecutionStepId:'S7'}),'FIRST_STEP'],['oversize string',plan({taskSummary:'x'.repeat(PLAN_LIMITS.summary+1)}),'PLAN_SUMMARY'],
  ['tool-call markup',plan({taskSummary:'<tool_call>replace_text</tool_call>'}),'PLAN_SUMMARY'],['unknown phase',plan({steps:[{id:'S1',phase:'SHELL',targetFile:'calc.py',objective:'x',doneWhen:'y'},{id:'S2',phase:'EDIT',targetFile:'calc.py',objective:'x',doneWhen:'y'}]}),'STEP_PHASE'],
] as const)test('plan parser rejects '+name,()=>{const p=parsePlanCandidate(value,ctx());assert.equal(p.valid,false);if(!p.valid)assert.equal(p.reason,reason);});
test('plan schema is closed: Host file enum, caps, no tool field',()=>{const s:any=planCandidateSchema(['calc.py']);assert.equal(s.additionalProperties,false);assert.equal(s.properties.requirements.maxItems,8);assert.equal(s.properties.steps.maxItems,8);assert.equal(s.properties.requirements.minItems,3);assert.deepEqual(s.properties.targetFiles.items.enum,['calc.py']);assert.ok(!JSON.stringify(s).includes('"tool"'));});

// ECO PLAN
test('Eco ACTIONABLE plan becomes a candidate with bounded pseudocode and no mutation authority',()=>{
  const v=parseEcoEngineer('PLAN',ecoPlan(),['README.md','calc.py','test_calc.py']);assert.equal(ecoActionability('PLAN',{status:'OK',value:v}),'ACTIONABLE');
  const c=ecoPlanCandidate(v,ctx(),null);assert.ok(c.valid);if(c.valid){assert.deepEqual(c.plan.steps.map(s=>s.phase),['EDIT','TEST']);assert.equal(c.plan.requirements[0]!.evidenceSource,'ECO_PLAN');}
  assert.equal((ecoEngineerSchema('PLAN',['calc.py']) as any).properties.boundedPseudocode.maxLength,ECO_ENGINEER_LIMITS.example);
  assert.throws(()=>parseEcoEngineer('PLAN',ecoPlan({boundedPseudocode:'x'.repeat(ECO_ENGINEER_LIMITS.example+1)}),['calc.py']));
  for(const key of ['tools','approve','write_file','actions','delegate'])assert.throws(()=>parseEcoEngineer('PLAN',{...ecoPlan(),[key]:true},['calc.py']));
});
test('Eco CANNOT_HELP and empty ADVICE classify as NONE; malformed/timeout distinct',()=>{
  const none=parseEcoEngineer('PLAN',ecoPlan({status:'CANNOT_HELP',recommendedSteps:[],implementationStrategy:[],firstConcreteStep:'',cannotHelpReason:'Spec unclear'}),['calc.py']);
  assert.equal(ecoActionability('PLAN',{status:'OK',value:none}),'NONE');assert.equal(ecoActionability('PLAN',{status:'OK',value:ecoPlan({recommendedSteps:[{phase:'TEST',targetFile:'',objective:'Run'}]})}),'NONE');
  assert.equal(ecoActionability('PLAN',{status:'MALFORMED'}),'MALFORMED');assert.equal(ecoActionability('PLAN',{status:'TIMEOUT'}),'TIMEOUT');assert.equal(ecoActionability('PLAN',null),'NOT_RUN');
  assert.equal(ecoPlanCandidate(none,ctx(),null).valid,false);
});
test('Eco step/failure schemas are closed and bounded',()=>{
  const step={status:'ACTIONABLE',objective:'o',suggestedApproach:['a'],boundedExample:'return 1',checks:['c'],confidence:.6};const fail={status:'ACTIONABLE',likelyRootCause:'r',repairSteps:['s'],boundedExample:'',testsToRun:['t'],confidence:.6};
  assert.deepEqual(parseEcoEngineer('STEP',step),step);assert.deepEqual(parseEcoEngineer('FAILURE',fail),fail);assert.throws(()=>parseEcoEngineer('STEP',{...step,tool:'x'}));assert.throws(()=>parseEcoEngineer('FAILURE',{...fail,repairSteps:['a','b','c','d']}));
  assert.ok(boundedEcoEngineerPacket({a:'x'.repeat(10000),b:'y'}).length<ECO_ENGINEER_LIMITS.packet+40);
});
test('Eco engineer malformed output fails open without retry; runtime swaps serialized; Stop fences',async()=>{
  const calls:string[]=[];const runtime:any={unload:async()=>{calls.push('unload');},complete:async()=>{calls.push('eco');return {choices:[{message:{content:'bad'},finish_reason:'stop'}]};}};
  assert.deepEqual(await consultEcoEngineer(runtime,'PLAN',{a:'b'},['calc.py'],signal(),()=>true),{status:'MALFORMED'});assert.deepEqual(calls,['unload','eco','unload']);
  const ctl=new AbortController();const late:any={unload:async()=>{},complete:async()=>{ctl.abort();return {choices:[{message:{content:JSON.stringify(ecoPlan())},finish_reason:'stop'}]};}};await assert.rejects(consultEcoEngineer(late,'PLAN',{},['calc.py'],ctl.signal,()=>true));
});

// JEV ARBITRATION
const facts=(o:Partial<PlanArbitrationFacts>={}):PlanArbitrationFacts=>({taskClass:'PYTHON_BUILD',anchorCount:6,mu1Valid:true,mu1Coverage:3,mu1Steps:2,mu1HasEdit:true,mu1HasTest:true,mu1Confidence:.8,ecoValid:true,ecoActionability:'ACTIONABLE',ecoCoverage:3,ecoSteps:2,ecoHasEdit:true,ecoHasTest:true,ecoConfidence:.7,...o});
test('deterministic plan fallback: only MU1, only Eco, both (coverage tie/greater), none',()=>{
  assert.equal(planFallback(facts({ecoValid:false})),'USE_MU1_PLAN');assert.equal(planFallback(facts({mu1Valid:false})),'USE_ECO_PLAN');
  assert.equal(planFallback(facts()),'USE_MU1_PLAN');assert.equal(planFallback(facts({ecoCoverage:5})),'USE_ECO_PLAN');assert.equal(planFallback(facts({mu1Valid:false,ecoValid:false})),'INSUFFICIENT_PLAN_STOP');
  assert.deepEqual(planAvailable(facts({mu1Valid:false,ecoValid:false,ecoActionability:'NONE'})),['INSUFFICIENT_PLAN_STOP']);
});
const jev=(choice:string,confidence:number|null=0.9):LocalDeliberationDecisionProvider=>({choose:async()=>({choice,confidence,latencyMs:5})});
test('Jev arbitration: accepted closed available choice; low confidence, arbitrary, unavailable and timeout fall back',async()=>{
  const q={kind:'PLAN_ARBITRATION' as const,facts:facts(),available:planAvailable(facts())};
  assert.equal((await resolveDeliberation(jev('USE_ECO_PLAN'),q,'USE_MU1_PLAN',signal(),()=>true)).choice,'USE_ECO_PLAN');
  for(const [p,reason] of [[jev('USE_ECO_PLAN',.4),'JEV_LOW_CONFIDENCE'],[jev('DELETE_REPO'),'JEV_INVALID'],[jev('INSUFFICIENT_PLAN_STOP'),'JEV_INVALID'],[jev('ALL'),'JEV_INVALID'],[{choose:()=>new Promise<never>(()=>{})},'JEV_TIMEOUT_OR_INVALID'],[null,'JEV_UNAVAILABLE']] as const){
    const r=await resolveDeliberation(p as any,q,'USE_MU1_PLAN',signal(),()=>true);assert.equal(r.choice,'USE_MU1_PLAN');assert.equal(r.fallbackUsed,true);assert.equal(r.reasonCode,reason);}
  const ctl=new AbortController();let resolve!:(v:any)=>void;const pending=resolveDeliberation({choose:()=>new Promise(r=>{resolve=r;})},q,'USE_MU1_PLAN',ctl.signal,()=>true);ctl.abort();resolve({choice:'USE_ECO_PLAN',confidence:1,latencyMs:1});await assert.rejects(pending);
});
test('Jev deliberation body carries allowlisted primitives only; provider rejects savings vocabulary',async()=>{
  const body=jevDeliberationBody({kind:'PLAN_ARBITRATION',facts:{...facts(),request:'PRIVATE SOURCE',plan:'SECRET PLAN',path:'calc.py'} as any,available:['USE_MU1_PLAN','USE_ECO_PLAN']});
  assert.doesNotMatch(JSON.stringify(body),/PRIVATE SOURCE|SECRET PLAN|calc\.py|README/);assert.deepEqual(Object.keys((body.questions.local_deliberation as any).criteria),['USE_MU1_PLAN','USE_ECO_PLAN']);
  const provider=new JevLocalDeliberationProvider({apiKey:'test',fetchFn:(async()=>new Response(JSON.stringify({answers:{local_deliberation:{type:'choice',choice:'EDIT_VERIFY',confidence:1}}}),{status:200})) as typeof fetch});
  await assert.rejects(provider.choose({kind:'STEP_PROGRESS',facts:{} as any,available:['STOP','REPLAN_ONCE']},signal()));
});

// WORK ORDER
test('work order is frozen, carries no authority, repair inserts a new generation',async()=>{
  const f=fixture();try{const b=await buildTaskBrief(f.tools,'p',TASK,'PYTHON_BUILD',signal(),()=>true);const p=parsePlanCandidate(plan(),planContext(b,true));assert.ok(p.valid);if(!p.valid)return;
    const o=freezeWorkOrder({source:'MU1',plan:p.plan,generation:1,taskClass:'PYTHON_BUILD',brief:b,budget:new CollaborationBudget(2).snapshot()});
    assert.ok(Object.isFrozen(o.requirements)&&Object.isFrozen(o.steps)&&Object.isFrozen(o.steps[0]));assert.throws(()=>{(o.requirements as any).push({});});assert.throws(()=>{(o.steps[0] as any).phase='SHELL';});
    assert.ok(!/tool|approve|execute/i.test(Object.keys(o).join(',')));
    const r=withRepairSteps(o,1,1,b,new CollaborationBudget(2).snapshot(),'calc.py');assert.equal(r.generation,2);assert.deepEqual(r.steps.map(s=>s.id),['S1','S2','F1','T1']);assert.equal(r.currentStep,2);assert.equal(o.steps.length,2);
    const tf=parsePlanCandidate(plan({steps:[{id:'S1',phase:'TEST',targetFile:'',objective:'Observe failure',doneWhen:'receipt'},{id:'S2',phase:'EDIT',targetFile:'calc.py',objective:'Fix',doneWhen:'edited'},{id:'S3',phase:'TEST',targetFile:'',objective:'Rerun',doneWhen:'pass'}]}),planContext(b,true));assert.ok(tf.valid);if(!tf.valid)return;
    const reuse=withRepairSteps(freezeWorkOrder({source:'MU1',plan:tf.plan,generation:1,taskClass:'PYTHON_BUILD',brief:b,budget:new CollaborationBudget(2).snapshot()}),0,1,b,new CollaborationBudget(2).snapshot(),'calc.py');
    assert.deepEqual(reuse.steps.map(s=>s.id),['S1','S2','S3']);assert.equal(reuse.currentStep,1);assert.equal(reuse.generation,2);
  }finally{f.close();}
});

// STEP BELTS
test('step-scoped belts are exact subsets of the Jev belt and native closed tools',()=>{
  const names=(phase:any,belt:any='PYTHON_BUILD',m=true,t=true)=>stepToolDefinitions(phase,belt,m,t).map(x=>x.function.name);
  assert.deepEqual(names('READ'),['read_file_range']);assert.deepEqual(names('EDIT'),['read_file_range','replace_text']);assert.deepEqual(names('TEST'),['run_python_tests']);assert.deepEqual(names('VERIFY'),['read_file_range','run_python_tests']);
  assert.deepEqual(names('EDIT','PYTHON_BUILD',false),['read_file_range']);assert.deepEqual(names('EDIT','READ_TRACE'),['read_file_range']);assert.deepEqual(names('TEST','JS_TS_BUILD'),[]);
  for(const phase of Object.keys(STEP_NATIVE_TOOLS))for(const n of names(phase))assert.ok(!/query_|git_|sqlite|json|yaml|shell|WRITE_FILE/.test(n));
  assert.ok(stepToolDefinitions('EDIT','PYTHON_BUILD',true,true).every(t=>(t.function.parameters as any).additionalProperties===false));
});
test('plan-first eligibility: mutating Python with edit+test belt only',()=>{
  const d=(belt:any)=>({toolBelt:belt});const i=amplificationInput('Implement calc.py and run tests',['calc.py'],true);
  assert.equal(deliberationEligible(d('PYTHON_BUILD'),i,true),true);assert.equal(deliberationEligible(d('PYTHON_BUILD'),i,false),false);assert.equal(deliberationEligible(d('READ_TRACE'),i,true),false);
  assert.equal(deliberationEligible(d('PYTHON_BUILD'),amplificationInput('Read calc.py',['calc.py'],true),true),false);assert.equal(deliberationEligible(d('JS_TS_BUILD'),amplificationInput('Implement index.ts',['index.ts'],true),true),false);
});

// SPEC REREAD
test('spec reread: identical same-hash avoided, changed hash executes, one narrower range allowed',()=>{
  const full=new Set(['README.md@aaa']),used=new Set<string>();
  assert.equal(rereadDecision(full,used,'README.md','aaa',1,120,6),'AVOID');assert.equal(rereadDecision(full,used,'README.md','bbb',1,120,6),'EXECUTE');
  assert.equal(rereadDecision(full,used,'README.md','aaa',2,3,6),'NARROW');assert.equal(rereadDecision(full,used,'README.md','aaa',4,5,6),'AVOID');assert.equal(rereadDecision(full,used,'other.md','aaa',1,5,6),'EXECUTE');
});

// NO PROGRESS / BUDGETS
test('collaboration budget: Eco max two total, one per phase; one replan',()=>{
  const b=new CollaborationBudget(2);b.useEco('PLAN');assert.equal(b.canEco('PLAN'),false);b.useEco('STEP');assert.equal(b.canEco('FAILURE'),false);assert.throws(()=>b.useEco('FAILURE'));
  b.useReplan();assert.equal(b.canReplan(),false);assert.throws(()=>b.useReplan());assert.equal(new CollaborationBudget(9).state.ecoMax,2);assert.equal(new CollaborationBudget(0).canEco('PLAN'),false);
});
test('no-progress and failure choices are Host-bounded',()=>{
  const f={taskClass:'PYTHON_BUILD' as const,stepPhase:'EDIT' as const,stepIndex:0,stepCount:2,noProgressCount:1,ecoAvailable:true,ecoStepAssistUsed:false,replanUsed:false,mutationsApplied:0,generationsUsed:2,candidateAvailable:false,candidateReachableLater:false,ecoLastSlot:false};
  assert.equal(progressFallback(f,0),'RUN_ECO_STEP_ASSIST');assert.equal(progressFallback({...f,ecoAvailable:false},0),'CONTINUE_WITH_STEP_REMINDER');assert.equal(progressFallback({...f,ecoAvailable:false},1),'REPLAN_ONCE');
  assert.deepEqual(progressAvailable({...f,replanUsed:true,ecoAvailable:false},0),['CONTINUE_WITH_STEP_REMINDER','STOP']);assert.deepEqual(progressAvailable(f,DELIBERATION_LIMITS.maxEscalations),['STOP']);
  const g={taskClass:'PYTHON_BUILD' as const,failureCount:1,repairsUsed:0,ecoAvailable:true,ecoFailureAssistUsed:false,replanUsed:false,mutationsApplied:1,generationsUsed:3,candidateAvailable:false,candidateReachableLater:false,ecoLastSlot:false};
  assert.equal(failureFallback(g),'ECO_FAILURE_ASSIST');assert.equal(failureFallback({...g,ecoAvailable:false}),'MU1_REPAIR_FROM_TEST_FACTS');assert.deepEqual(failureAvailable({...g,repairsUsed:DELIBERATION_LIMITS.maxRepairs}),['STOP']);
});
test('Eco slot reservation: reachable-later reserves the final slot; available-now launches; impossible rounds never reserve',()=>{
  const base={taskClass:'PYTHON_BUILD' as const,failureCount:1,repairsUsed:0,ecoAvailable:true,ecoFailureAssistUsed:false,replanUsed:false,mutationsApplied:0,generationsUsed:2,candidateAvailable:false,candidateReachableLater:true,ecoLastSlot:true};
  // T1 TEST-first shape: reachable later + last slot -> assist filtered, repair selected.
  assert.ok(!failureAvailable(base).includes('ECO_FAILURE_ASSIST'));assert.equal(failureFallback(base),'MU1_REPAIR_FROM_TEST_FACTS');
  // T2 round reachable now -> CANDIDATE_PATCH offered and preferred by fallback.
  const now={...base,failureCount:2,repairsUsed:1,mutationsApplied:1,candidateAvailable:true};
  assert.ok(failureAvailable(now).includes('CANDIDATE_PATCH'));assert.equal(failureFallback(now),'CANDIDATE_PATCH');
  // T3 candidate feature disabled (no reachability) -> assist may use the last slot.
  const off={...base,candidateReachableLater:false};assert.ok(failureAvailable(off).includes('ECO_FAILURE_ASSIST'));assert.equal(failureFallback(off),'ECO_FAILURE_ASSIST');
  // T4 round already used -> no reservation.
  assert.equal(failureFallback({...base,candidateReachableLater:false,candidateAvailable:false}),'ECO_FAILURE_ASSIST');
  // T5/T6 non-mutating or stopped -> reachableLater false -> same as T3/T4 (no reservation).
  assert.equal(failureFallback({...base,candidateReachableLater:false,ecoLastSlot:true}),'ECO_FAILURE_ASSIST');
  // Not the last slot (a second phase remains) -> no reservation even while reachable.
  assert.equal(failureFallback({...base,ecoLastSlot:false}),'ECO_FAILURE_ASSIST');
  // Jev cannot select a filtered choice: reserved state removes it from the closed set.
  assert.deepEqual(failureAvailable(base),['MU1_REPAIR_FROM_TEST_FACTS','REPLAN_ONCE','STOP']);
});

// END-TO-END (fake inference, real Host tools/authority)
function harness(f:ReturnType<typeof fixture>,script:{plan?:unknown;eco?:unknown;candidate?:unknown;ecoCandidate?:unknown;adoption?:unknown;steps:any[];hook?:(n:number)=>void},opts:{policy?:'auto'|'ask';jev?:LocalDeliberationDecisionProvider|null;ecoMax?:0|1|2;ecoPlanSkip?:boolean;tests?:()=>Promise<unknown>}={}){
  const requests:any[]=[],events:any[]=[],records:any[]=[],actions:any[]=[];let n=0;
  const runtime:any={unload:async()=>{},complete:async(id:string,_gpu:boolean,messages:any[],options:any)=>{
    requests.push({id,messages:structuredClone(messages),schema:!!options.schema,tools:options.tools?.map((t:any)=>t.function.name)});script.hook?.(requests.length);
    if(options.schema){const props=Object.keys(options.schema.properties??{});
      const payload=id==='eco'?(props.includes('edits')?script.ecoCandidate:script.eco):props.includes('edits')?script.candidate:props.includes('decision')?script.adoption:script.plan;
      return {choices:[{finish_reason:'stop',message:{content:JSON.stringify(payload)}}]};}
    return {choices:[{finish_reason:'stop',message:script.steps[n++]??{role:'assistant',content:'Done'}}]};}};
  const authority=new MuxBoostLocalActionAuthority(async()=>f.root,[]);authority.setPolicy('c',opts.policy??'auto');
  const ctl=new AbortController();let current=true;
  const action=async(r:unknown)=>{const result=await authority.request(r,{projectId:'p',localConversationId:'c',runId:'r',generation:'g'},ctl.signal,()=>current);actions.push(result);return result;};
  const decision={...fallbackDecision(amplificationInput(TASK,['calc.py'],true)),ecoPlanningConsult:(opts.ecoMax??2)>0&&!opts.ecoPlanSkip?'RUN' as const:'SKIP' as const,ecoConsultBudget:opts.ecoMax??2};
  const run=()=>deliberateFlow({runtime,tools:f.tools,projectId:'p',task:TASK,gpu:false,signal:ctl.signal,current:()=>current,settings:{enabled:true,router:'jev',maxEcoConsults:opts.ecoMax??2,research:'off'},decision,deliberation:opts.jev??null,emit:e=>events.push(e),action,mutationNote:null,records,runPythonTests:opts.tests??(async()=>readFileSync(join(f.root,'calc.py'),'utf8')===IMPL?{status:'OK',exitCode:0,stderr:'Ran 3 tests\nOK'}:{status:'FAILED',exitCode:1,stderr:'FAIL: test_multiple\nAssertionError: 10 != 13'})});
  return {run,requests,events,records,actions,authority,abort:()=>ctl.abort(),stale:()=>{current=false;}};
}
test('E2E plan -> work order -> EDIT via native replace_text -> Host approval -> TEST pass; planning exposes no tools',async()=>{
  const f=fixture();try{const h=harness(f,{plan:plan(),steps:[edit(),call('run_python_tests',{})]},{ecoMax:0});const flow=(await h.run())!;
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL);assert.equal(h.actions[0].status,'OK');assert.equal(h.actions[0].binding.action,'APPLY_PATCH');
    assert.equal(h.requests[0].schema,true);assert.equal(h.requests[0].tools,undefined);assert.deepEqual(h.requests[1].tools,['read_file_range','replace_text']);assert.deepEqual(h.requests[2].tools,['run_python_tests']);
    const states=h.records.filter(r=>r.kind==='work-order'&&r.event==='STEP_DONE').map((r:any)=>r.reason);assert.deepEqual(states,['MUTATION_APPLIED','TEST_PASSED']);
    const progress=h.events.filter(e=>e.tool==='local-progress').map(e=>JSON.parse(e.detail).state);for(const s of ['TASK_BRIEF_READY','PLAN_CANDIDATE_READY','WORK_ORDER_READY','STEP_EDIT','MUTATION_REQUESTED','MUTATION_APPLIED','STEP_TEST','TEST_RESULT'])assert.ok(progress.includes(s),s);
    assert.ok(h.requests[1].messages[0].content.includes('WORK ORDER'));assert.equal(h.requests[1].messages.filter((m:any)=>m.role==='user').length,1);assert.ok(!flow.steps.some((s:any)=>s.status==='FAILED'));
    assert.equal(h.records.find(r=>r.kind==='deliberation-summary').finalTestPassed,true);
  }finally{f.close();}
});
test('E2E repeated spec reads do not consume execution budget and escalate NO_PROGRESS boundedly',async()=>{
  const f=fixture();try{const read=call('read_file_range',{path:'README.md',lineStart:1,lineEnd:120});
    const h=harness(f,{plan:plan(),steps:Array.from({length:40},()=>read)},{ecoMax:0});const flow=(await h.run())!;
    const s=h.records.find(r=>r.kind==='deliberation-summary');assert.ok(s.SPEC_REREAD_AVOIDED_COUNT>=3);assert.ok(s.generations<=EXECUTION_LIMITS.generations);assert.ok(s.escalations>=1&&s.escalations<=DELIBERATION_LIMITS.maxEscalations);
    assert.ok(h.events.some(e=>String(e.detail).includes('ALREADY_AVAILABLE_IN_TASK_BRIEF')));assert.ok(h.events.some(e=>e.tool==='local-progress'&&e.detail.includes('NO_PROGRESS_ON_WORK_ORDER_STEP')));
    assert.equal(h.records.filter(r=>r.kind==='plan-candidate'&&r.source==='MU1_REPLAN').length<=1,true);assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),CALC);assert.ok(flow.steps.some((x:any)=>x.status==='FAILED'&&String(x.error).startsWith('WORK_ORDER_STOPPED')));
    assert.ok(!flow.steps.some((x:any)=>x.intent?.tool==='read_file_range'&&x.intent.arguments.path==='README.md'));
  }finally{f.close();}
});
test('E2E failing test -> recovery with Eco failure assist -> MU-1 repair -> pass',async()=>{
  const f=fixture();try{const wrong='def total_cost(quantity):\n    if quantity < 0:\n        raise ValueError("negative")\n    if quantity == 0:\n        return 0\n    return 7 + 3 * quantity\n';
    const fail={status:'ACTIONABLE',likelyRootCause:'Off by one unit',repairSteps:['Use quantity - 1'],boundedExample:'return 7 + 3 * (quantity - 1)',testsToRun:['test_multiple'],confidence:.8};
    // Failure assist is exercised while it is legitimately offered: with the plan consult
    // skipped, this spend is not the last Eco slot, so no candidate reservation applies.
    // A confident Jev choice keeps the assist path selected.
    const assist:LocalDeliberationDecisionProvider={choose:async q=>({choice:q.kind==='FAILURE_RECOVERY'?'ECO_FAILURE_ASSIST':'STOP',confidence:.9,latencyMs:1})};
    const h=harness(f,{plan:plan(),eco:fail,steps:[edit(CALC,wrong),call('run_python_tests',{}),edit('    return 7 + 3 * quantity\n','    return 7 + 3 * (quantity - 1)\n'),call('run_python_tests',{})]},{ecoMax:2,ecoPlanSkip:true,jev:assist});
    const flow=(await h.run())!;
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL);
    // The plan consult was skipped, so the only Eco record is the ACTIONABLE failure assist.
    assert.deepEqual(h.records.filter(r=>r.kind==='eco').map((r:any)=>[r.phase,r.actionability]),[['FAILURE','ACTIONABLE']]);
    assert.ok(h.requests.some(r=>r.tools?.includes('replace_text')&&r.messages[1].content.includes('Eco advice (untrusted advisory data')&&r.messages[1].content.includes('AssertionError: 10 != 13')));
    assert.ok(h.records.some(r=>r.kind==='failure-decision'));assert.ok(h.events.some(e=>e.tool==='local-progress'&&e.detail.includes('RECOVERY')));assert.equal(h.records.find(r=>r.kind==='deliberation-summary').finalTestPassed,true);
    assert.ok(h.records.filter(r=>r.kind==='eco').length<=2);assert.ok(flow.steps.filter((s:any)=>s.actionResult?.status==='OK').length===2);
  }finally{f.close();}
});
test('E2E invalid MU-1 plan -> Eco plan rescue -> Jev arbitration -> work order reaches mutation and tests',async()=>{
  const f=fixture();try{let asked:any=null;const provider:LocalDeliberationDecisionProvider={choose:async q=>{if(q.kind==='PLAN_ARBITRATION')asked=q;return {choice:q.kind==='PLAN_ARBITRATION'?'USE_ECO_PLAN':'STOP',confidence:.9,latencyMs:3};}};
    const h=harness(f,{plan:{bad:true},eco:ecoPlan(),steps:[edit(),call('run_python_tests',{})]},{jev:provider,ecoMax:2});await h.run();
    assert.ok(asked);assert.deepEqual(asked.available,['USE_ECO_PLAN','MU1_REVISE_WITH_ECO_FEEDBACK']);assert.equal(h.records.find(r=>r.kind==='work-order'&&r.generation===1).source,'ECO');
    assert.equal(h.records.find(r=>r.kind==='eco'&&r.phase==='PLAN').actionability,'ACTIONABLE');assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL);
    assert.ok(h.requests.find(r=>r.id==='high'&&r.tools)!.messages[0].content.includes('Eco plan feedback (untrusted advisory data)'));
  }finally{f.close();}
});

// ROLE SEPARATION
test('Eco and Jev cannot mutate; MU-1 native tool_calls are the only action source; Host owns approval',async()=>{
  for(const file of ['apps/desktop/src/main/muxboost/eco-engineer.ts','apps/desktop/src/main/jev-local-deliberation-provider.ts','apps/desktop/src/main/muxboost/local-deliberation-policy.ts','apps/desktop/src/main/muxboost/local-plan.ts'])assert.doesNotMatch(readFileSync(file,'utf8'),/actions\.request|prepareLocalExactEdit|runLocalPythonTests|tools\.execute|spawn\(|writeFile/,file);
  // Candidate evaluation never reaches a mutation/approval path: scratch writes only.
  const candidateModule=readFileSync('apps/desktop/src/main/muxboost/local-candidate-patch.ts','utf8');
  assert.doesNotMatch(candidateModule,/actions\.request|prepareLocalExactEdit|MuxBoostLocalActionAuthority|service\.actions/);
  // The flow may prepare/adopt edits only through the same o.action approval pipeline;
  // it never reaches the service authority or parses model tool calls itself.
  assert.doesNotMatch(readFileSync('apps/desktop/src/main/muxboost/deliberate-flow.ts','utf8'),/actions\.request|parseLocalNativeAction|MuxBoostLocalActionAuthority/);
  // Eco suggests code in prose; nothing is executed without an MU-1 native call.
  const f=fixture();try{const h=harness(f,{plan:plan(),eco:ecoPlan(),steps:[{role:'assistant',content:'<tool_call>replace_text</tool_call> def total_cost(q): return 0'},{role:'assistant',content:'I will edit calc.py.'}]},{ecoMax:2});await h.run();
    assert.equal(h.actions.length,0);assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),CALC);}finally{f.close();}
  // Ask policy: Host raises an approval card; nothing is written until the Host decision.
  const g=fixture();try{const h=harness(g,{plan:plan(),steps:[edit(),call('run_python_tests',{})]},{policy:'ask',ecoMax:0});const pending=h.run();
    for(let i=0;i<200&&!h.authority.approvals().length;i++)await new Promise(r=>setTimeout(r,5));const card=h.authority.approvals()[0];assert.ok(card);assert.equal(readFileSync(join(g.root,'calc.py'),'utf8'),CALC);
    h.authority.decide(card.binding,'deny');await pending;assert.equal(h.actions[0].status,'DENIED');assert.equal(readFileSync(join(g.root,'calc.py'),'utf8'),CALC);}finally{g.close();}
});
test('Stop and stale generation after native response fence mutation',async()=>{
  for(const mode of ['stop','stale']){const f=fixture();try{let h:any;h=harness(f,{plan:plan(),steps:[edit()],hook:(n)=>{if(n===2){if(mode==='stop')h.abort();else h.stale();}}},{ecoMax:0});
    await assert.rejects(h.run());assert.equal(h.actions.length,0);assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),CALC);}finally{f.close();}}
});
test('edit scope: work-order step cannot mutate spec or tests; failed prepare is honest and recoverable',async()=>{
  const f=fixture();try{const h=harness(f,{plan:plan(),steps:[call('replace_text',{relativePath:'test_calc.py',expectedOldText:'13',replacementText:'10',reason:'x'}),call('replace_text',{relativePath:'calc.py',expectedOldText:'NOT THERE',replacementText:'x',reason:'x'}),edit(),call('run_python_tests',{})]},{ecoMax:0});const flow=(await h.run())!;
    assert.equal(readFileSync(join(f.root,'test_calc.py'),'utf8'),TESTS);assert.ok(h.records.some(r=>r.event==='EDIT_SCOPE_DENIED'));assert.ok(flow.steps.some((s:any)=>s.status==='FAILED'&&s.error==='ACTION_TEXT_NOT_FOUND'));
    assert.ok(flow.steps.some((s:any)=>s.intent?.tool==='replace_text'&&s.result?.status==='OK'));assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL);
  }finally{f.close();}
});

// RAW REGRESSION / PROVIDER ISOLATION
test('amplification OFF keeps the accepted raw native path; deliberation layered only inside amplifiedFlow',()=>{
  const service=readFileSync('apps/desktop/src/main/muxboost/service.ts','utf8');assert.match(service,/amplification\.enabled \? await amplifiedFlow\(/);assert.doesNotMatch(service,/deliberateFlow\s*\(|new WorkOrder|from ['"].*(?:deliberate-flow|work-order-executor)/);
  // MAIN may inject the revocable Jev decision provider; execution still
  // enters deliberation exclusively through the enabled amplified flow.
  assert.match(service,/deliberation:this\.jevCredentials\?new JevLocalDeliberationProvider/);
  for(const file of ['tool-loop.ts','local-native-protocol.ts','local-exact-edit.ts','local-file-content.ts','tools.ts','local-action-authority.ts'])assert.doesNotMatch(readFileSync('apps/desktop/src/main/muxboost/'+file,'utf8'),/deliberat|WorkOrder|local-plan|eco-engineer/i,file);
  assert.match(readFileSync('apps/desktop/src/main/muxboost/amplified-flow.ts','utf8'),/deliberationEligible\(decision/);
});
test('provider paths and Adaptive Savings never import the local deliberation layer; no benchmark special cases',()=>{
  const walk=(d:string):string[]=>readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(d,e.name)):[join(d,e.name)]);
  for(const file of [...walk('apps/desktop/src/main/providers'),'apps/desktop/src/main/savings-decision.ts','apps/desktop/src/main/jev-savings-provider.ts'])assert.doesNotMatch(readFileSync(file,'utf8'),/deliberate-flow|local-deliberation|local-plan|eco-engineer|work-order-executor|local-candidate-patch|LocalWorkOrder/,file);
  for(const file of ['local-task-brief.ts','local-plan.ts','eco-engineer.ts','local-deliberation-policy.ts','work-order-executor.ts','local-candidate-patch.ts','deliberate-flow.ts'])assert.doesNotMatch(readFileSync('apps/desktop/src/main/muxboost/'+file,'utf8'),new RegExp(['doc'+'patch','MU1_'+'CAPBENCH','reactive_?'+'sheet','hidden.?'+'checker','cap'+'bench'].join('|'),'i'),file);
  assert.equal(anchorCoverage(['total_cost','valueerror'],'Implement total_cost; raise ValueError'),2);
});
test('unittest facts digest keeps every failure header, project frame and exception within the bound',()=>{
  const out=['test_a (t.T.test_a) ... FAIL','test_b (t.T.test_b) ... ERROR','','======','FAIL: test_a (t.T.test_a)','Traceback (most recent call last):','  File "C:\\p\\test_x.py", line 5, in test_a','    self.assertEqual(f(1), 2)','AssertionError: 3 != 2','','ERROR: test_b (t.T.test_b)','Traceback (most recent call last):','  File "C:\\Python\\Lib\\unittest\\case.py", line 58, in testPartExecutor','    yield','  File "C:\\p\\mod.py", line 9, in g','    if n <= 0:',"TypeError: '<=' not supported between instances of 'str' and 'int'",...Array(80).fill('x'.repeat(60)),'Ran 2 tests in 0.001s','FAILED (failures=1, errors=1)'].join('\r\n');
  const d=unittestFacts(out,1500);assert.ok(d.length<=1500);for(const s of ['FAIL: test_a','ERROR: test_b','AssertionError: 3 != 2','TypeError','File "mod.py", line 9, in g','if n <= 0:','FAILED (failures=1, errors=1)'])assert.ok(d.includes(s),s);assert.ok(!d.includes('case.py'));
});
test('executor progress records are observational only',()=>{const p=new WorkOrderProgress();p.mark('WORK_ORDER_READY','x');assert.deepEqual(Object.keys(p.records[0]!),['kind','state','detail']);assert.ok(!('action' in (WorkOrderExecutor.prototype as any)));});

// RECOVERY-02 repairs (proven by S1/S4 forensics)
test('Eco single-EDIT plan is normalized before validation into a valid candidate',()=>{
  const one=parseEcoEngineer('PLAN',ecoPlan({recommendedSteps:[{phase:'EDIT',targetFile:'calc.py',objective:'Implement total_cost with guard and unit pricing'}]}),['calc.py']);
  const c=ecoPlanCandidate(one,ctx(),null);assert.ok(c.valid);if(!c.valid)return;
  assert.deepEqual(c.plan.steps.map(s=>s.phase),['EDIT','TEST']);assert.deepEqual(c.normalized,['APPENDED_TEST_STEP']);
});
test('vacuous-but-valid Eco output classifies NONE; substantive output stays ACTIONABLE',()=>{
  const vacuous=parseEcoEngineer('FAILURE',{status:'ACTIONABLE',likelyRootCause:'code is wrong',repairSteps:['1','2','3'],boundedExample:'The corrected lines could adapt.',testsToRun:['t'],confidence:.9});
  assert.equal(ecoActionability('FAILURE',{status:'OK',value:vacuous}),'NONE');
  const good=parseEcoEngineer('FAILURE',{status:'ACTIONABLE',likelyRootCause:'off by one',repairSteps:['Change q to q - 1 in the return'],boundedExample:'',testsToRun:['t'],confidence:.9});
  assert.equal(ecoActionability('FAILURE',{status:'OK',value:good}),'ACTIONABLE');
  const codeOnly=parseEcoEngineer('STEP',{status:'ACTIONABLE',objective:'x',suggestedApproach:['1'],boundedExample:'return 7 + 3 * (q - 1)',checks:[],confidence:.9});
  assert.equal(ecoActionability('STEP',{status:'OK',value:codeOnly}),'ACTIONABLE');
  const thinPlan=parseEcoEngineer('PLAN',ecoPlan({recommendedSteps:[{phase:'EDIT',targetFile:'calc.py',objective:'do it'}],firstConcreteStep:'x',implementationStrategy:[]}),['calc.py']);
  assert.equal(ecoActionability('PLAN',{status:'OK',value:thinPlan}),'NONE');
});
test('failingTestNames extracts unique FAIL/ERROR names; repair step objective binds them to the next TEST',async()=>{
  assert.deepEqual(failingTestNames('FAIL: test_a (t.T.test_a)\nok\nERROR: test_b (t.T.test_b)\nFAIL: test_a (t.T.test_a)'),['test_a','test_b']);
  const f=fixture();try{const b=await buildTaskBrief(f.tools,'p',TASK,'PYTHON_BUILD',signal(),()=>true);const p=parsePlanCandidate(plan(),planContext(b,true));assert.ok(p.valid);if(!p.valid)return;
    const o=freezeWorkOrder({source:'MU1',plan:p.plan,generation:1,taskClass:'PYTHON_BUILD',brief:b,budget:new CollaborationBudget(2).snapshot()});
    const r=withRepairSteps(o,1,1,b,new CollaborationBudget(2).snapshot(),'calc.py',['test_multiple','test_zero']);
    const f1=r.steps.find(s=>s.id==='F1')!;assert.ok(f1.objective.includes('test_multiple'));assert.ok(f1.objective.includes('calc.py'));assert.ok(f1.doneWhen.includes('TEST'));assert.equal(r.currentStep,2);
  }finally{f.close();}
});
test('EDIT step prompt carries requirement IDs and the current target source inline',async()=>{
  const f=fixture();try{const h=harness(f,{plan:plan(),steps:[edit(),call('run_python_tests',{})]},{ecoMax:0});await h.run();
    const user=h.requests.find(r=>r.tools?.includes('replace_text'))!.messages.find((m:any)=>m.role==='user').content;
    for(const s of ['Requirements under test','R1:','R2:','Current calc.py sha256=','raise NotImplementedError','do not re-read'])assert.ok(user.includes(s),s);
  }finally{f.close();}
});
test('E2E malformed calls get corrective feedback, consume no no-progress strike, and the step still completes',async()=>{
  const f=fixture();try{const bad=call('read_file_range',{path:'calc.py'});
    const h=harness(f,{plan:plan(),steps:[bad,bad,bad,edit(),call('run_python_tests',{})]},{ecoMax:0});const flow=(await h.run())!;
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL);
    const gens=h.records.filter(r=>r.event==='GENERATION'&&r.outcome==='INVALID_TOOL_CALL');assert.equal(gens.length,3);assert.ok(gens.every((g:any)=>g.progressNeutral));
    assert.ok(!h.events.some(e=>e.tool==='local-progress'&&e.detail.includes('NO_PROGRESS_ON_WORK_ORDER_STEP')));
    const corrected=h.requests.find(r=>r.id==='high'&&r.messages.some((m:any)=>m.role==='user'&&m.content.includes('INVALID_TOOL_CALL')));
    assert.ok(corrected);const note=corrected.messages.find((m:any)=>m.role==='user').content;assert.ok(note.includes('lineStart'));assert.ok(note.includes('already shown'));
    assert.equal(h.records.find(r=>r.kind==='deliberation-summary').finalTestPassed,true);assert.ok(!flow.steps.some((s:any)=>s.status==='FAILED'));
  }finally{f.close();}
});
test('E2E malformed-only loop is bounded by the generation cap, not no-progress',async()=>{
  const f=fixture();try{const bad=call('read_file_range',{path:'calc.py'});
    const h=harness(f,{plan:plan(),steps:Array.from({length:40},()=>bad)},{ecoMax:0});await h.run();
    const s=h.records.find(r=>r.kind==='deliberation-summary');assert.equal(s.stopReason,'BUDGET_EXHAUSTED_GENERATIONS');
    assert.ok(s.generations<=EXECUTION_LIMITS.generations);assert.ok(!h.events.some(e=>String(e.detail).includes('NO_PROGRESS_ON_WORK_ORDER_STEP')));
  }finally{f.close();}
});
test('E2E prose-only replies still count as no-progress and stop boundedly',async()=>{
  const f=fixture();try{const prose={role:'assistant',content:'I will edit calc.py now.'};
    const h=harness(f,{plan:plan(),steps:Array.from({length:12},()=>prose)},{ecoMax:0});const flow=(await h.run())!;
    assert.ok(h.events.some(e=>e.tool==='local-progress'&&e.detail.includes('NO_PROGRESS_ON_WORK_ORDER_STEP')));
    assert.ok(flow.steps.some((s:any)=>s.status==='FAILED'&&String(s.error).startsWith('WORK_ORDER_STOPPED')));assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),CALC);
  }finally{f.close();}
});
test('E2E non-actionable Eco failure output is never injected into MU-1 prompts',async()=>{
  const f=fixture();try{
    const vacuous={status:'ACTIONABLE',likelyRootCause:'code is wrong',repairSteps:['1','2','3'],boundedExample:'The corrected lines could adapt.',testsToRun:['test_multiple'],confidence:.9};
    const wrong='def total_cost(quantity):\n    return 0\n';
    // With the plan consult skipped, this FAILURE consult is not the last Eco slot, so the
    // candidate reservation does not suppress it; a confident Jev choice selects it.
    const assist:LocalDeliberationDecisionProvider={choose:async q=>({choice:q.kind==='FAILURE_RECOVERY'?'ECO_FAILURE_ASSIST':'STOP',confidence:.9,latencyMs:1})};
    const h=harness(f,{plan:plan(),eco:vacuous,steps:[edit(CALC,wrong),call('run_python_tests',{}),edit('    return 0\n',IMPL.slice('def total_cost(quantity):\n'.length)),call('run_python_tests',{})]},{ecoMax:2,ecoPlanSkip:true,jev:assist});
    const flow=(await h.run())!;
    assert.ok(h.records.some(r=>r.kind==='eco'&&r.phase==='FAILURE'&&r.actionability==='NONE'));
    assert.ok(!h.requests.some(r=>r.id==='high'&&r.messages.some((m:any)=>m.content.includes('Eco advice'))));
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL);assert.equal(h.records.find(r=>r.kind==='deliberation-summary').finalTestPassed,true);
    assert.ok(flow.steps.some((s:any)=>s.actionResult?.status==='OK'));
  }finally{f.close();}
});
test('E2E S1-like recovery converges within the existing budgets',async()=>{
  const f=fixture();try{
    const wrong='def total_cost(quantity):\n    if quantity < 0:\n        raise ValueError("negative")\n    return 7 + 3 * quantity\n';
    const fail={status:'ACTIONABLE',likelyRootCause:'Zero case and off-by-one on additional units',repairSteps:['Add the quantity == 0 branch returning 0','Change quantity to quantity - 1 in the final return'],boundedExample:'if quantity == 0:\n    return 0\nreturn 7 + 3 * (quantity - 1)',testsToRun:['test_zero','test_multiple'],confidence:.8};
    const h=harness(f,{plan:plan(),eco:fail,steps:[edit(CALC,wrong),call('run_python_tests',{}),edit('    return 7 + 3 * quantity\n','    if quantity == 0:\n        return 0\n    return 7 + 3 * (quantity - 1)\n'),call('run_python_tests',{})]},{ecoMax:2});
    const flow=(await h.run())!;
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL);
    const s=h.records.find(r=>r.kind==='deliberation-summary');assert.equal(s.finalTestPassed,true);assert.ok(s.budget.ecoUsed<=2);assert.ok(s.repairs<=DELIBERATION_LIMITS.maxRepairs);assert.equal(s.stopReason,undefined);
    const repairUser=h.requests.find(r=>r.id==='high'&&r.tools?.includes('replace_text')&&r.messages.some((m:any)=>m.role==='user'&&m.content.includes('CURRENT STEP F1')))!.messages.find((m:any)=>m.role==='user').content;
    assert.ok(repairUser.includes('test_multiple'));assert.ok(repairUser.includes('Requirements under test'));
  }finally{f.close();}
});

// CANDIDATE PATCH COLLABORATION (Recovery 03)
const editableSet=()=>new Set(['calc.py']);
const currentOf=(text=CALC)=>(p:string)=>p==='calc.py'?{hash:shaText(text),text}:undefined;
const candValue=(content=IMPL,o:Record<string,unknown>={})=>({edits:[{relativePath:'calc.py',expectedOldText:'',replacementText:'',newContent:content}],requirementIds:['R1','R2'],rationaleSummary:'implement per spec',...o});
const arbFacts=(o:Partial<CandidateArbitrationFacts>={}):CandidateArbitrationFacts=>({taskClass:'PYTHON_BUILD',mu1Candidate:true,mu1ApplyValid:true,mu1SyntaxValid:true,mu1TestPass:3,mu1TestFail:0,mu1DiffBytes:120,mu1Requirements:3,ecoCandidate:true,ecoApplyValid:true,ecoSyntaxValid:true,ecoTestPass:1,ecoTestFail:2,ecoDiffBytes:90,ecoRequirements:2,...o});

test('candidate output parse is closed and bounded: shape, file enum, one edit form each',()=>{
  const cur=currentOf();const v=parseCandidateOutput(candValue(),editableSet(),cur,false);
  assert.equal(v.edits[0]!.relativePath,'calc.py');assert.equal(v.edits[0]!.expectedOldText,CALC);assert.equal(v.edits[0]!.replacementText,IMPL); // whole-file normalized to EXACT_REPLACE
  const span=parseCandidateOutput(candValue('',{edits:[{relativePath:'calc.py',expectedOldText:CALC,replacementText:IMPL,newContent:''}]}),editableSet(),cur,false);
  assert.equal(span.edits[0]!.expectedOldText,CALC);
  for(const [name,bad] of [
    ['null',null],['extra key',{...candValue(),extra:1}],['missing field',{edits:[],requirementIds:[],rationaleSummary:'x'}],
    ['empty edits',{...candValue(),edits:[]}],['non-editable file',{...candValue(),edits:[{relativePath:'test_calc.py',expectedOldText:'',replacementText:'',newContent:'x'}]}],
    ['traversal',{...candValue(),edits:[{relativePath:'../calc.py',expectedOldText:'',replacementText:'',newContent:'x'}]}],
    ['both forms',{...candValue(),edits:[{relativePath:'calc.py',expectedOldText:'a',replacementText:'b',newContent:'c'}]}],
    ['neither form',{...candValue(),edits:[{relativePath:'calc.py',expectedOldText:'',replacementText:'',newContent:''}]}],
    ['bad requirement',{...candValue(),requirementIds:['R9']}],['duplicate file',{...candValue(),edits:[{relativePath:'calc.py',expectedOldText:'',replacementText:'',newContent:'a'},{relativePath:'calc.py',expectedOldText:'',replacementText:'',newContent:'b'}]}],
  ] as const)assert.throws(()=>parseCandidateOutput(bad,editableSet(),cur,false),Error,name);
});
test('candidate build binds base hashes and is immutable; multi-file bound holds',()=>{
  const c=buildCandidatePatch('MU1','C1',parseCandidateOutput(candValue(),editableSet(),currentOf(),false),currentOf());
  assert.equal(c.patchType,'EXACT_REPLACE');assert.deepEqual(c.targetFiles,['calc.py']);assert.equal(c.baseFileHashes[0],shaText(CALC));assert.equal(c.author,'MU1');
  assert.ok(Object.isFrozen(c)&&Object.isFrozen(c.patchPayload)&&Object.isFrozen(c.patchPayload[0]));assert.throws(()=>{(c.patchPayload as any).push({});});
  const four=new Set(['a.py','b.py','c.py','d.py']),curAny=(p:string)=>({hash:'h'+p,text:'x'});
  assert.throws(()=>parseCandidateOutput({edits:['a.py','b.py','c.py','d.py'].map(p=>({relativePath:p,expectedOldText:'',replacementText:'',newContent:'x'})),requirementIds:[],rationaleSummary:'x'},four,curAny,false),/CANDIDATE_FILES/);
});
test('applyExactReplace shares the real span law: unique match, no-change, ambiguity',()=>{
  assert.equal(applyExactReplace('ab\n', {relativePath:'x',expectedOldText:'a',replacementText:'c'}),'cb\n');
  assert.throws(()=>applyExactReplace('a\na\n',{relativePath:'x',expectedOldText:'a\n',replacementText:'b'}),/AMBIGUOUS/);
  assert.throws(()=>applyExactReplace('zz',{relativePath:'x',expectedOldText:'a',replacementText:'b'}),/NOT_FOUND/);
});
test('candidate scratch evaluation: stale base rejected; real project untouched; public tests run inside scratch only',async()=>{
  const f=fixture();try{
    const stale=buildCandidatePatch('MU1','C1',parseCandidateOutput(candValue(),editableSet(),(p)=>p==='calc.py'?{hash:'stale-base',text:CALC}:undefined,false),(p)=>p==='calc.py'?{hash:'stale-base',text:CALC}:undefined);
    const e0=await evaluateCandidatePatch(f.tools,'p',stale,{signal:signal(),current:()=>true});
    assert.equal(e0.applyValid,false);assert.equal(e0.applyError,'CANDIDATE_STALE_BASE');assert.equal(e0.testPassCount,0);assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),CALC);
    const good=buildCandidatePatch('MU1','C1',parseCandidateOutput(candValue(),editableSet(),currentOf(),false),currentOf());
    const e1=await evaluateCandidatePatch(f.tools,'p',good,{signal:signal(),current:()=>true});
    assert.equal(e1.applyValid,true);assert.equal(e1.syntaxValid,true);assert.equal(e1.testFailCount,0);assert.equal(e1.testPassCount,3);assert.equal(e1.exitCode,0);assert.deepEqual(e1.changedFiles,['calc.py']);assert.ok(e1.diffBytes>0);
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),CALC); // real project untouched by scratch evaluation
    const bad=buildCandidatePatch('ECO','C2',parseCandidateOutput(candValue('def total_cost(quantity):\n    return 0\n'),editableSet(),currentOf(),false),currentOf());
    const e2=await evaluateCandidatePatch(f.tools,'p',bad,{signal:signal(),current:()=>true});
    assert.equal(e2.applyValid,true);assert.equal(e2.syntaxValid,true);assert.ok(e2.testFailCount>0);assert.equal(e2.testPassCount,1);
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),CALC);
  }finally{f.close();}
});
test('failure capsule carries only public facts: failing names, failed test bodies, requirements, current source, prior diff',async()=>{
  const f=fixture();try{
    const tests=readFileSync(join(f.root,'test_calc.py'),'utf8');
    const snippets=failedTestSnippets(tests,['test_multiple']);assert.ok(snippets.includes('def test_multiple'));assert.ok(!snippets.includes('def test_zero'));
    const capsule=buildFailureCapsule({step:{id:'S2',phase:'TEST',objective:'Run tests',doneWhen:'pass'},requirements:[{id:'R1',requirement:'neg raises'}],failingTests:['test_multiple'],testFacts:'FAIL: test_multiple\nAssertionError: 0 != 13',testFileText:tests,currentSource:[{path:'calc.py',hash:shaText(CALC),text:CALC}],appliedDiff:'-return 0\n+return 1',attempts:'edit applied: calc.py\ntest run: FAILED'});
    for(const s of ['S2','R1','test_multiple','AssertionError','calc.py','return 0','edit applied'])assert.ok(capsule.text.includes(s),s);
    assert.ok(capsule.bytes<=CANDIDATE_LIMITS.capsuleChars+8);
  }finally{f.close();}
});
test('candidate arbitration: passing outranks failing; single-winner deterministic; both-pass prefers MU-1; neither revises; low-confidence falls back',async()=>{
  assert.deepEqual(candidateArbitrationAvailable(arbFacts()),['USE_MU1_CANDIDATE']);assert.equal(candidateArbitrationFallback(arbFacts()),'USE_MU1_CANDIDATE');
  assert.deepEqual(candidateArbitrationAvailable(arbFacts({mu1TestFail:1,mu1TestPass:2,ecoTestFail:0,ecoTestPass:3})),['USE_ECO_CANDIDATE']);
  assert.equal(candidateArbitrationFallback(arbFacts({mu1TestFail:1,mu1TestPass:2,ecoTestFail:0,ecoTestPass:3})),'USE_ECO_CANDIDATE');
  const both=arbFacts({ecoTestFail:0,ecoTestPass:3});
  assert.deepEqual(candidateArbitrationAvailable(both),['USE_MU1_CANDIDATE','USE_ECO_CANDIDATE','MU1_REVISE','STOP']);assert.equal(candidateArbitrationFallback(both),'USE_MU1_CANDIDATE');
  const neither=arbFacts({mu1TestFail:1,mu1TestPass:2});
  assert.deepEqual(candidateArbitrationAvailable(neither),['MU1_REVISE','STOP']);assert.equal(candidateArbitrationFallback(neither),'MU1_REVISE');
  const q={kind:'CANDIDATE_ARBITRATION' as const,facts:both,available:candidateArbitrationAvailable(both)};
  const low=await resolveDeliberation(jev('USE_ECO_CANDIDATE',.4),q,'USE_MU1_CANDIDATE',signal(),()=>true);
  assert.equal(low.choice,'USE_MU1_CANDIDATE');assert.equal(low.fallbackUsed,true);assert.equal(low.reasonCode,'JEV_LOW_CONFIDENCE');
  const confident=await resolveDeliberation(jev('USE_ECO_CANDIDATE',.9),q,'USE_MU1_CANDIDATE',signal(),()=>true);
  assert.equal(confident.choice,'USE_ECO_CANDIDATE');assert.equal(confident.fallbackUsed,false);
});
test('Jev candidate arbitration body carries bounded metadata only — never patch text or paths',()=>{
  const body=jevDeliberationBody({kind:'CANDIDATE_ARBITRATION',facts:{...arbFacts(),patch:'SECRET_DIFF',path:'calc.py'} as any,available:['USE_MU1_CANDIDATE','USE_ECO_CANDIDATE','MU1_REVISE','STOP']});
  const s=JSON.stringify(body);assert.ok(s.includes('mu1TestPass')&&s.includes('ecoTestFail'));
  assert.doesNotMatch(s,/SECRET_DIFF|expectedOldText|replacementText|newContent|calc\.py|def total_cost/);
  assert.deepEqual(Object.keys((body.questions.local_deliberation as any).criteria),['USE_MU1_CANDIDATE','USE_ECO_CANDIDATE','MU1_REVISE','STOP']);
});
test('candidate test step inserts one TEST step after the adopted apply',async()=>{
  const f=fixture();try{const b=await buildTaskBrief(f.tools,'p',TASK,'PYTHON_BUILD',signal(),()=>true);const p=parsePlanCandidate(plan(),planContext(b,true));assert.ok(p.valid);if(!p.valid)return;
    const o=freezeWorkOrder({source:'MU1',plan:p.plan,generation:1,taskClass:'PYTHON_BUILD',brief:b,budget:new CollaborationBudget(2).snapshot()});
    const r=withCandidateTestStep(o,1,1,b,new CollaborationBudget(2).snapshot());
    assert.equal(r.generation,2);assert.deepEqual(r.steps.map(s=>s.id),['S1','S2','C1']);assert.equal(r.steps[2]!.phase,'TEST');assert.equal(r.currentStep,2);
  }finally{f.close();}
});
const WRONG='def total_cost(quantity):\n    return 0\n';
const FIX_BODY='    if quantity < 0:\n        raise ValueError("negative")\n    if quantity == 0:\n        return 0\n    return 7 + 3 * (quantity - 1)\n';
test('E2E candidate collaboration: non-converged repair -> MU-1+Eco candidates -> scratch eval -> arbitration -> MU-1 adoption -> approved real apply -> real test pass',async()=>{
  const f=fixture();try{
    const h=harness(f,{plan:plan(),eco:ecoPlan(),
      candidate:candValue(),
      ecoCandidate:{edits:[{relativePath:'calc.py',expectedOldText:'',replacementText:'',newContent:WRONG}],requirementIds:['R1'],rationaleSummary:'eco try',status:'ACTIONABLE',confidence:.6},
      adoption:{decision:'ADOPT_CANDIDATE',candidateId:'C1',rationale:'it passed scratch'},
      steps:[edit(CALC,WRONG),call('run_python_tests',{}),edit('    return 0\n','    return 1\n'),call('run_python_tests',{}),call('run_python_tests',{})]},
      {ecoMax:2});
    const flow=(await h.run())!;
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL);
    const s=h.records.find(r=>r.kind==='deliberation-summary');assert.equal(s.finalTestPassed,true);assert.equal(s.candidatesUsed,1);
    assert.ok(h.records.some(r=>r.kind==='failure-capsule'));
    assert.ok(h.records.some(r=>r.kind==='candidate'&&r.author==='MU1'&&r.event==='CREATED'));
    assert.ok(h.records.some(r=>r.kind==='candidate'&&r.author==='ECO'&&r.event==='CREATED'));
    const evals=h.records.filter(r=>r.kind==='candidate-eval');assert.equal(evals.length,2);assert.ok(evals.every((e:any)=>e.applyValid));
    assert.ok(evals.some(e=>e.author==='MU1'&&e.testFailCount===0&&e.testPassCount===3));assert.ok(evals.some(e=>e.author==='ECO'&&e.testFailCount>0));
    assert.ok(h.records.some(r=>r.kind==='candidate-arbitration'&&r.choice==='USE_MU1_CANDIDATE'));
    assert.ok(h.records.some(r=>r.kind==='candidate-adoption'&&r.decision==='ADOPT_CANDIDATE'&&r.candidateId==='C1'));
    assert.equal(h.records.filter(r=>r.kind==='candidate-apply'&&r.status==='OK').length,1); // exactly one real apply after approval
    assert.equal(h.actions.length,3);assert.ok(h.actions.every(a=>a.status==='OK'));
    assert.equal(s.budget.ecoUsed,2);assert.ok(s.budget.ecoUsed<=2);assert.equal(s.budget.replanUsed,0);
    assert.ok(!flow.steps.some((x:any)=>String(x.error??'').includes('WORK_ORDER_STOPPED')));
  }finally{f.close();}
});
test('E2E candidate adoption is non-negotiable: MU-1 REVISE routes to bounded repair; nothing from the candidates is applied',async()=>{
  const f=fixture();try{
    const h=harness(f,{plan:plan(),eco:ecoPlan(),
      candidate:candValue(),ecoCandidate:{edits:[{relativePath:'calc.py',expectedOldText:'',replacementText:'',newContent:WRONG}],requirementIds:[],rationaleSummary:'x',status:'ACTIONABLE',confidence:.5},
      adoption:{decision:'REVISE',candidateId:'',rationale:'repair it myself'},
      steps:[edit(CALC,WRONG),call('run_python_tests',{}),edit('    return 0\n','    return 1\n'),call('run_python_tests',{}),edit('    return 1\n',FIX_BODY),call('run_python_tests',{})]},
      {ecoMax:2});
    await h.run();
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL); // via the F2 repair, not the candidate
    assert.ok(h.records.some(r=>r.kind==='candidate-adoption'&&r.decision==='REVISE'));
    assert.ok(!h.records.some(r=>r.kind==='candidate-apply'&&r.status==='OK'));
    assert.ok(h.records.some(r=>r.kind==='work-order'&&r.repair===2));
    assert.equal(h.records.find(r=>r.kind==='deliberation-summary').finalTestPassed,true);
  }finally{f.close();}
});
test('E2E MU-1 STOP at adoption stops boundedly with the candidate never applied',async()=>{
  const f=fixture();try{
    const h=harness(f,{plan:plan(),eco:ecoPlan(),
      candidate:candValue(),ecoCandidate:{edits:[{relativePath:'calc.py',expectedOldText:'',replacementText:'',newContent:WRONG}],requirementIds:[],rationaleSummary:'x',status:'ACTIONABLE',confidence:.5},
      adoption:{decision:'STOP',candidateId:'',rationale:'not confident'},
      steps:[edit(CALC,WRONG),call('run_python_tests',{}),edit('    return 0\n','    return 1\n'),call('run_python_tests',{})]},
      {ecoMax:2});
    const flow=(await h.run())!;
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),'def total_cost(quantity):\n    return 1\n');
    assert.equal(h.records.find(r=>r.kind==='deliberation-summary').stopReason,'CANDIDATE_STOP');
    assert.ok(!h.records.some(r=>r.kind==='candidate-apply'&&r.status==='OK'));
    assert.ok(flow.steps.some((s:any)=>String(s.error??'').includes('WORK_ORDER_STOPPED')));
  }finally{f.close();}
});
test('E2E adopted candidate still requires normal approval; denial leaves the project unchanged',async()=>{
  const f=fixture();try{
    const h=harness(f,{plan:plan(),eco:ecoPlan(),
      candidate:candValue(),ecoCandidate:{edits:[{relativePath:'calc.py',expectedOldText:'',replacementText:'',newContent:WRONG}],requirementIds:[],rationaleSummary:'x',status:'ACTIONABLE',confidence:.5},
      adoption:{decision:'ADOPT_CANDIDATE',candidateId:'C1',rationale:'passed'},
      steps:[edit(CALC,WRONG),call('run_python_tests',{}),edit('    return 0\n','    return 1\n'),call('run_python_tests',{})]},
      {policy:'ask',ecoMax:2});
    const pending=h.run();const decided=new Set<string>();
    for(let i=0;i<4000;i++){
      await new Promise(r=>setTimeout(r,10));
      const open=h.authority.approvals().filter((c:any)=>!decided.has(c.binding.approvalId));
      if(!open.length){if(h.actions.length>=3)break;continue;}
      for(const card of open){decided.add(card.binding.approvalId);h.authority.decide(card.binding,decided.size<3?'approve':'deny');}
      if(decided.size>=3)break;
    }
    await pending;
    assert.equal(h.actions.length,3);assert.equal(h.actions[2].status,'DENIED');
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),'def total_cost(quantity):\n    return 1\n');
    assert.equal(h.records.find(r=>r.kind==='deliberation-summary').stopReason,'CANDIDATE_STOP');
  }finally{f.close();}
});
test('E2E failing candidates keep the path bounded: arbitration MU1_REVISE -> normal repair',async()=>{
  const f=fixture();try{
    const h=harness(f,{plan:plan(),eco:ecoPlan(),
      candidate:candValue(WRONG),ecoCandidate:{edits:[{relativePath:'calc.py',expectedOldText:'',replacementText:'',newContent:WRONG}],requirementIds:[],rationaleSummary:'x',status:'ACTIONABLE',confidence:.5},
      adoption:{decision:'REVISE',candidateId:'',rationale:''},
      steps:[edit(CALC,WRONG),call('run_python_tests',{}),edit('    return 0\n','    return 1\n'),call('run_python_tests',{}),edit('    return 1\n',FIX_BODY),call('run_python_tests',{})]},
      {ecoMax:2});
    await h.run();
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL);
    assert.ok(h.records.some(r=>r.kind==='candidate-arbitration'&&r.choice==='MU1_REVISE'));
    assert.ok(!h.requests.some(r=>r.messages?.some((m:any)=>typeof m.content==='string'&&m.content.includes('Candidate A')))); // no adoption prompt when nothing passes
    assert.equal(h.records.find(r=>r.kind==='deliberation-summary').finalTestPassed,true);
  }finally{f.close();}
});
test('E2E TEST-first order (R4 shape): last Eco slot reserved at zero-mutation failure; candidate round fires after mutation+failure using the reserved slot',async()=>{
  const f=fixture();try{
    const testFirst=plan({steps:[{id:'S1',phase:'TEST',targetFile:'',objective:'Run the public tests to observe current failures',doneWhen:'test results observed'},{id:'S2',phase:'EDIT',targetFile:'calc.py',objective:'Implement total_cost per requirements',doneWhen:'edit applied'},{id:'S3',phase:'TEST',targetFile:'',objective:'Re-run tests',doneWhen:'tests pass'}],firstExecutionStepId:'S1'});
    const h=harness(f,{plan:testFirst,eco:ecoPlan(),
      candidate:candValue(),
      ecoCandidate:{edits:[{relativePath:'calc.py',expectedOldText:'',replacementText:'',newContent:WRONG}],requirementIds:['R1'],rationaleSummary:'eco try',status:'ACTIONABLE',confidence:.6},
      adoption:{decision:'ADOPT_CANDIDATE',candidateId:'C1',rationale:'passed scratch'},
      steps:[call('run_python_tests',{}),edit('    raise NotImplementedError\n','    return 1\n'),call('run_python_tests',{}),call('run_python_tests',{})]},
      {ecoMax:2});
    await h.run();
    // Failure 1 at zero mutations: reachable later + last slot -> assist filtered, bounded repair chosen.
    const f1=h.records.find(r=>r.kind==='failure-decision'&&r.facts?.failureCount===1);
    assert.equal(f1.facts.mutationsApplied,0);assert.equal(f1.facts.candidateReachableLater,true);assert.equal(f1.facts.candidateAvailable,false);assert.equal(f1.facts.ecoLastSlot,true);
    assert.equal(f1.ecoSlotReserved,true);assert.ok(!f1.available.includes('ECO_FAILURE_ASSIST'));assert.equal(f1.choice,'MU1_REPAIR_FROM_TEST_FACTS');
    // Failure 2 after a real mutation: round is now available and selected; the reserved slot funds the Eco candidate.
    const f2=h.records.find(r=>r.kind==='failure-decision'&&r.facts?.failureCount===2);
    assert.equal(f2.facts.candidateAvailable,true);assert.equal(f2.choice,'CANDIDATE_PATCH');
    assert.ok(h.records.some(r=>r.kind==='candidate'&&r.author==='ECO'&&r.event==='CREATED'));
    assert.ok(h.records.some(r=>r.kind==='candidate-eval'&&r.author==='ECO'));
    assert.ok(h.records.some(r=>r.kind==='candidate-adoption'&&r.decision==='ADOPT_CANDIDATE'&&r.candidateId==='C1'));
    assert.equal(h.records.filter(r=>r.kind==='candidate-apply'&&r.status==='OK').length,1);
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL);
    const s=h.records.find(r=>r.kind==='deliberation-summary');assert.equal(s.finalTestPassed,true);assert.equal(s.budget.ecoUsed,2);assert.ok(s.budget.ecoUsed<=2);
  }finally{f.close();}
});

// GLOBAL ECO RESERVATION + NO-PROGRESS CANDIDATE TRIGGER (Recovery 05)
test('global Eco reservation: the same helper governs step-assist; the reserved slot cannot be spent outside a candidate round',()=>{
  const np={taskClass:'PYTHON_BUILD' as const,stepPhase:'EDIT' as const,stepIndex:1,stepCount:3,noProgressCount:1,ecoAvailable:true,ecoStepAssistUsed:false,replanUsed:false,mutationsApplied:0,generationsUsed:3,candidateAvailable:false,candidateReachableLater:true,ecoLastSlot:true};
  // T2: reserved last slot -> RUN_ECO_STEP_ASSIST filtered from the closed set entirely; bounded non-Eco fallback.
  assert.ok(!progressAvailable(np,0).includes('RUN_ECO_STEP_ASSIST'));
  assert.equal(progressFallback(np,0),'CONTINUE_WITH_STEP_REMINDER');
  assert.deepEqual(progressAvailable(np,0),['CONTINUE_WITH_STEP_REMINDER','REPLAN_ONCE','STOP']);
  // Not the last slot -> assist remains lawful.
  assert.ok(progressAvailable({...np,ecoLastSlot:false},0).includes('RUN_ECO_STEP_ASSIST'));
  // Trigger now available -> CANDIDATE_PATCH offered and preferred; assist still filtered (reserved slot funds the round).
  const trig={...np,mutationsApplied:1,candidateAvailable:true};
  assert.ok(progressAvailable(trig,0).includes('CANDIDATE_PATCH'));
  assert.ok(!progressAvailable(trig,0).includes('RUN_ECO_STEP_ASSIST'));
  assert.equal(progressFallback(trig,0),'CANDIDATE_PATCH');
  // Reservation released once the round is impossible (used / disabled / non-mutating / stopped) -> assist normal again.
  assert.equal(progressFallback({...np,candidateReachableLater:false},0),'RUN_ECO_STEP_ASSIST');
  // The escalation cap still bounds everything.
  assert.deepEqual(progressAvailable(trig,DELIBERATION_LIMITS.maxEscalations),['STOP']);
});
test('post-mutation no-progress trigger requires real evidence: mutation + failed test + moved source or repair + >=2 stalls + Eco slot + EDIT step',()=>{
  const base={reachableLater:true,stepPhase:'EDIT' as const,mutationsApplied:1,failedTests:1,sourceMovedSinceFailure:true,repairsUsed:1,consecutiveNoProgress:2,ecoSlotFree:true};
  assert.equal(candidateFromNoProgress(base),true);                                   // T3 all conditions
  assert.equal(candidateFromNoProgress({...base,consecutiveNoProgress:1}),false);      // T4 one harmless no-op is not a stall
  assert.equal(candidateFromNoProgress({...base,mutationsApplied:0}),false);           // T5 no real mutation yet
  assert.equal(candidateFromNoProgress({...base,failedTests:0}),false);                // T6 no failed-test receipt
  assert.equal(candidateFromNoProgress({...base,stepPhase:'TEST' as const}),false);    // not an EDIT/REPAIR step
  assert.equal(candidateFromNoProgress({...base,ecoSlotFree:false}),false);            // no slot to fund the Eco candidate
  assert.equal(candidateFromNoProgress({...base,reachableLater:false}),false);         // T8 used / disabled / non-mutating / stopped
  // The source-moved OR repair-attempted disjunct is honest either way.
  assert.equal(candidateFromNoProgress({...base,sourceMovedSinceFailure:false,repairsUsed:1}),true);
  assert.equal(candidateFromNoProgress({...base,sourceMovedSinceFailure:false,repairsUsed:0}),false);
  // The shared reservation fact itself.
  assert.equal(ecoSlotReservedForCandidate({candidateReachableLater:true,ecoLastSlot:true}),true);
  assert.equal(ecoSlotReservedForCandidate({candidateReachableLater:true,ecoLastSlot:false}),false);
  assert.equal(ecoSlotReservedForCandidate({candidateReachableLater:false,ecoLastSlot:true}),false);
});
test('failure capsule marks test-evidence freshness honestly; absent when not supplied',()=>{
  const f=fixture();try{const tests=readFileSync(join(f.root,'test_calc.py'),'utf8');
    const cap=buildFailureCapsule({step:{id:'S3',phase:'EDIT',targetFile:'calc.py',objective:'Fix',doneWhen:'applied'},requirements:[{id:'R1',requirement:'neg raises'}],failingTests:['test_multiple'],testFacts:'FAIL: test_multiple',testFileText:tests,currentSource:[{path:'calc.py',hash:shaText(CALC),text:CALC}],appliedDiff:'',attempts:'failed replace_text: ACTION_NO_CHANGE',freshness:{evidence:'PRE_MUTATION',sourceStateAtFailure:'calc.py=abc123',mutationsSince:1,stalledEdits:2,trigger:'NO_PROGRESS'}});
    for(const s of ['TEST_EVIDENCE_FRESHNESS: PRE_MUTATION','Trigger: NO_PROGRESS','calc.py=abc123','Mutations since that receipt: 1','non-applying generations on the active step: 2'])assert.ok(cap.text.includes(s),s);
    assert.ok(cap.bytes<=CANDIDATE_LIMITS.capsuleChars+8);
    const plain=buildFailureCapsule({step:{id:'S2',phase:'TEST',objective:'t',doneWhen:'p'},requirements:[],failingTests:[],testFacts:'',testFileText:'',currentSource:[],appliedDiff:'',attempts:''});
    assert.ok(!plain.text.includes('TEST_EVIDENCE_FRESHNESS'));
  }finally{f.close();}
});
test('E2E no-progress trigger: stalled EDIT after mutation+failed test launches the candidate round on the reserved slot',async()=>{
  const f=fixture();try{
    // TEST-first order; S3 is a second EDIT step that stalls on non-applying edits.
    const testFirst=plan({steps:[
      {id:'S1',phase:'TEST',targetFile:'',objective:'Observe failures',doneWhen:'receipt'},
      {id:'S2',phase:'EDIT',targetFile:'calc.py',objective:'Implement total_cost',doneWhen:'applied'},
      {id:'S3',phase:'EDIT',targetFile:'calc.py',objective:'Handle edge cases',doneWhen:'applied'},
      {id:'S4',phase:'TEST',targetFile:'',objective:'Re-run tests',doneWhen:'pass'}],firstExecutionStepId:'S1'});
    const noop=call('replace_text',{relativePath:'calc.py',expectedOldText:'NOT PRESENT',replacementText:'x',reason:'x'});
    const h=harness(f,{plan:testFirst,eco:ecoPlan(),
      candidate:candValue(),
      ecoCandidate:{edits:[{relativePath:'calc.py',expectedOldText:'',replacementText:'',newContent:'def total_cost(quantity):\n    return 42\n'}],requirementIds:['R1'],rationaleSummary:'eco try',status:'ACTIONABLE',confidence:.6},
      adoption:{decision:'ADOPT_CANDIDATE',candidateId:'C1',rationale:'passed scratch'},
      steps:[call('run_python_tests',{}),edit(CALC,WRONG),noop,noop,call('run_python_tests',{}),call('run_python_tests',{})]},
      {ecoMax:2});
    await h.run();
    const np=h.records.find(r=>r.kind==='no-progress-decision');
    assert.equal(np.facts.candidateAvailable,true);assert.equal(np.facts.candidateReachableLater,true);assert.equal(np.facts.ecoLastSlot,true);
    assert.equal(np.choice,'CANDIDATE_PATCH');
    // The Eco candidate was funded by the reserved slot; totals never exceed 2.
    assert.ok(h.records.some(r=>r.kind==='candidate'&&r.author==='ECO'&&r.event==='CREATED'));
    assert.ok(h.records.some(r=>r.kind==='candidate-eval'&&r.author==='ECO'));
    assert.ok(h.records.some(r=>r.kind==='candidate-adoption'&&r.decision==='ADOPT_CANDIDATE'&&r.candidateId==='C1'));
    assert.equal(h.records.filter(r=>r.kind==='candidate-apply'&&r.status==='OK').length,1);
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL);
    const s=h.records.find(r=>r.kind==='deliberation-summary');assert.equal(s.finalTestPassed,true);assert.equal(s.budget.ecoUsed,2);assert.equal(s.candidatesUsed,1);
    // The capsule honestly marked the pre-mutation (stale) test evidence and the trigger source.
    const cap=h.records.find(r=>r.kind==='failure-capsule');
    assert.equal(cap.trigger,'NO_PROGRESS');assert.equal(cap.testEvidenceFreshness,'PRE_MUTATION');
  }finally{f.close();}
});
test('E2E reserved slot blocks step-assist while no candidate is yet available; Eco count unchanged',async()=>{
  const f=fixture();try{
    // EDIT-first plan; S1 stalls on non-applying edits. The plan consult already used Eco #1,
    // so the last slot is reserved for a later candidate round — but no test has failed yet,
    // so the no-progress trigger is not available and step-assist must NOT consume the slot.
    const noop=call('replace_text',{relativePath:'calc.py',expectedOldText:'NOT PRESENT',replacementText:'x',reason:'x'});
    const h=harness(f,{plan:plan(),eco:ecoPlan(),steps:[noop,noop,noop,noop,edit(),call('run_python_tests',{})]},{ecoMax:2});
    await h.run();
    const np1=h.records.filter(r=>r.kind==='no-progress-decision')[0];
    assert.equal(np1.facts.candidateAvailable,false);assert.equal(np1.facts.candidateReachableLater,true);assert.equal(np1.facts.ecoLastSlot,true);
    assert.equal(np1.ecoSlotReserved,true);assert.equal(np1.stepAssistBlocked,true);
    assert.ok(!np1.available.includes('RUN_ECO_STEP_ASSIST'));
    assert.ok(!h.records.some(r=>r.kind==='eco'&&r.phase==='STEP')); // the reserved slot was never spent on assist
    assert.equal(h.records.find(r=>r.kind==='deliberation-summary').budget.ecoUsed,1);
    assert.equal(readFileSync(join(f.root,'calc.py'),'utf8'),IMPL); // converged through reminder + replan without the slot
  }finally{f.close();}
});
