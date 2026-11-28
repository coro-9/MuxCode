import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { RepoTools, validateTool } from './tools.js';
import { ToolLoop } from './tool-loop.js';
import { LocalCodingProgress } from './local-progress.js';
import { explicitTaskFiles, localTaskIntake, INTAKE_MAX_BYTES } from './local-task-intake.js';
import { MuxBoostLocalActionAuthority } from './local-action-authority.js';
import { runLocalPythonTests, runLocalPythonCompile } from './local-python-tests.js';
import { amplificationInput, resolveAmplificationDecision, fallbackDecision } from './local-amplification-policy.js';
import { collaborateEco, parseEcoCollaboration, ecoCollaborationSchema } from './eco-collaborator.js';
import { Mu1AmplificationCoordinator } from './amplification-coordinator.js';
const signal=()=>new AbortController().signal;
function fixture(){
  const root=mkdtempSync(join(homedir(),'muxcode-recovery-test-'));
  const tools=new RepoTools({} as any,async()=>root);
  tools.list=async()=>({files:readdirSync(root).filter(p=>!p.startsWith('__')),truncated:false});
  const put=(path:string,text:string)=>writeFileSync(join(root,path),text);
  put('README.md','Implement double(value) in value.py. Test with test_value.py.\n');
  put('value.py','def double(value):\n    return 0\n');
  put('test_value.py','import unittest\nfrom value import double\nclass TestValue(unittest.TestCase):\n    def test_double(self):\n        self.assertEqual(double(4), 8)\n');
  return {root,tools,put,close:()=>rmSync(root,{recursive:true,force:true})};
}
test('explicit path extraction denies absolute/traversal/private names and never derives paths from task semantics',()=>{
 assert.deepEqual(explicitTaskFiles('Implement src/parser.ts using README.md and package.json.'),['src/parser.ts','README.md','package.json']);
 assert.deepEqual(explicitTaskFiles('Read ../escape.py /root/x.py C:\\secret.py hidden_tests.py private/x.py .env'),[]);
});
test('intake contains exact current snippets, bounded bytes, hashes/ranges and only safe metadata',async()=>{
 const f=fixture();try{f.put('hidden_tests.py','secret');f.put('unrelated.py','unrelated');const a=await localTaskIntake(f.tools,'p','Implement value.py according to README.md',signal(),()=>true);
 assert.ok(a.byteCount<=INTAKE_MAX_BYTES);assert.equal(a.byteCount,Buffer.byteLength(JSON.stringify(a)));assert.ok(a.relevantSourceSnippets.length<=4);assert.ok(!JSON.stringify(a).includes('hidden_tests'));assert.ok(!a.sourceHashes.some(s=>s.path==='unrelated.py'));
 const first=a.sourceHashes.find(s=>s.path==='value.py')!;f.put('value.py','def double(value):\n    return value * 2\n');const b=await localTaskIntake(f.tools,'p','Implement value.py according to README.md',signal(),()=>true);assert.notEqual(b.sourceHashes.find(s=>s.path==='value.py')!.hash,first.hash);
 }finally{f.close();}
});
test('intake caps UTF-8 bytes and cancels stale reads',async()=>{
 const f=fixture();try{f.put('README.md','\u0645'.repeat(10000));const b=await localTaskIntake(f.tools,'p','Implement value.py README.md',signal(),()=>true);assert.ok(b.truncated);assert.ok(b.byteCount<=INTAKE_MAX_BYTES);await assert.rejects(localTaskIntake(f.tools,'p','read',signal(),()=>false),/STALE/);}finally{f.close();}
});
test('Attempt001 exact call shapes: EOF clamps; line19 rejected; no Host contract relaxation',async()=>{
 const f=fixture();try{f.put('README.md',Array.from({length:18},(_,i)=>'line '+i).join('\n'));
 for(const end of [200,120,18]){const r=await f.tools.execute('p',validateTool({tool:'read_file_range',arguments:{path:'README.md',lineStart:1,lineEnd:end}})) as any;assert.equal(r.lineEnd,18);assert.equal(r.truncated,false);}
 for(const end of [200,120])await assert.rejects(f.tools.execute('p',validateTool({tool:'read_file_range',arguments:{path:'README.md',lineStart:19,lineEnd:end}})),/INVALID_READ_RANGE.*actualLineCount.*18/);
 await assert.rejects(f.tools.read('p','../escape.py',1,2));
 }finally{f.close();}
});
for(const mode of ['unavailable','low','malformed','timeout'] as const)test(mode+' complex coding -> safe belt and Eco RUN',async()=>{
 const i=amplificationInput('Implement Python and run tests',['value.py'],true);const p=mode==='unavailable'?null:{decide:mode==='timeout'?()=>new Promise<any>(()=>{}):async()=>mode==='low'?{...fallbackDecision(i),confidence:.65}:{unexpected:true} as any};
 const r=await resolveAmplificationDecision(p,i,signal(),()=>true);assert.equal(r.toolBelt,'PYTHON_BUILD');assert.equal(r.ecoPlanningConsult,'RUN');assert.equal(r.ecoConsultBudget,2);
});
test('uncertain simple read remains read-only and skips Eco',async()=>{const r=await resolveAmplificationDecision(null,amplificationInput('Read notes.txt',['notes.txt'],true),signal(),()=>true);assert.equal(r.toolBelt,'READ_TRACE');assert.equal(r.ecoPlanningConsult,'SKIP');});
test('failure fallback can reserve Eco after an initial confident SOLO decision',async()=>{
 const settings={enabled:true,router:'jev' as const,maxEcoConsults:2 as const,research:'off' as const};
 const c=new Mu1AmplificationCoordinator(settings,{decide:async i=>i.phase==='PRE_TASK'?{...fallbackDecision(i),confidence:.9,ecoConsultBudget:0,ecoPlanningConsult:'SKIP'}:{...fallbackDecision(i),confidence:.1}},'Implement Python and test',['value.py'],signal(),()=>true,async()=>({status:'NO_ADVICE',confidence:.5}));
 await c.route();await c.recovery({phase:'FAILURE',requirement:'test',projectContext:'',proposedPlan:'',constraints:'',diffSummary:'',failures:'fail',verifierFindings:''},1);assert.equal(c.failureConsults,1);
});
test('Eco compact phase schemas reject extra fields, oversize arrays, strings and nonnumeric confidence',()=>{
 const plan={status:'ADVICE',missedRequirements:[],logicRisks:[],recommendedSteps:['Run tests.'],confidence:.8};const fail={status:'ADVICE',likelyRootCause:'Wrong multiplier.',evidence:['test failed'],repairSteps:['Use two.'],confidence:.8};
 assert.deepEqual(parseEcoCollaboration(plan),plan);assert.deepEqual(parseEcoCollaboration(fail,'FAILURE'),fail);assert.equal(ecoCollaborationSchema('PLAN').required.length,5);
 for(const bad of [{...plan,tools:[]},{...plan,confidence:'0.8'},{...plan,recommendedSteps:['x'.repeat(161)]},{...plan,logicRisks:['a','b','c','d']}])assert.throws(()=>parseEcoCollaboration(bad));
 assert.throws(()=>parseEcoCollaboration(plan,'FAILURE'));
});
test('malformed Eco fails open without retry; runtime swaps are serialized',async()=>{
 const calls:string[]=[];const runtime:any={unload:async()=>{calls.push('unload');},complete:async()=>{calls.push('eco');return {choices:[{message:{content:'bad'},finish_reason:'stop'}]};}};
 const r=await collaborateEco(runtime,{phase:'PLAN',requirement:'task',projectContext:'',proposedPlan:'',constraints:'',diffSummary:'',failures:'',verifierFindings:''},signal(),()=>true);assert.equal(r.status,'MALFORMED');assert.deepEqual(calls,['unload','eco','unload']);
});
test('synthetic MU-1 READ -> WRITE -> COMPILE -> TEST uses real Host authority and exact offered schema',async()=>{
 const f=fixture();try{
  const ctl=signal(),authority=new MuxBoostLocalActionAuthority(async()=>f.root,[]);authority.setPolicy('c','auto');
  const schemaCalls:any[]=[];let n=0;const runtime:any={complete:async(_id:any,_gpu:any,messages:any,options:any)=>{
   schemaCalls.push(options.schema);assert.equal(messages[1].content,'Implement value.py according to README.md and test.');
   const hash=(await f.tools.readText('p','value.py')).hash;
   const steps=[{tool:'read_small_file',arguments:{path:'value.py'}},{tool:'WRITE_FILE',arguments:{relativePath:'value.py',expectedOldHash:hash,content:'def double(value):\n    return value * 2\n',reason:'Implement requested behavior'}},{tool:'run_python_compile',arguments:{}},{tool:'run_python_tests',arguments:{}},{tool:'answer',arguments:{}}];
   return {choices:[{message:{content:JSON.stringify(steps[n++])},finish_reason:'stop'}]};}};
  const progress=new LocalCodingProgress(true);const loop=new ToolLoop(runtime,f.tools);
  const flow=await loop.highAgentRead(false,'p','Implement value.py according to README.md and test.',ctl,r=>authority.request(r,{projectId:'p',localConversationId:'c',runId:'r',generation:'g'},ctl,()=>true),undefined,undefined,undefined,{belt:'PYTHON_BUILD',generation:'g',current:()=>true,progress,intake:()=>localTaskIntake(f.tools,'p','Implement value.py according to README.md and test.',ctl,()=>true),runPythonCompile:()=>runLocalPythonCompile(f.tools,'p',ctl,()=>true),runPythonTests:()=>runLocalPythonTests(f.tools,'p',ctl,()=>true)});
  assert.equal((flow.steps[1] as any).actionResult.status,'OK');assert.equal((flow.steps[3] as any).result.status,'OK');assert.match(readFileSync(join(f.root,'value.py'),'utf8'),/value \* 2/);assert.ok(progress.records.some(r=>r.state==='MUTATION_APPLIED'));assert.ok(progress.records.some(r=>r.state==='TEST_RUN'));
  const names=schemaCalls[0].oneOf.map((b:any)=>b.properties.tool.enum[0]);assert.ok(!names.includes('query_json'));assert.ok(!names.includes('query_sqlite'));assert.ok(names.includes('APPLY_PATCH'));assert.ok(names.includes('run_python_compile'));
 }finally{f.close();}
});
test('NO_PROGRESS stops repeated successful reads after three with no mutation',async()=>{
 const f=fixture();try{let n=0;const runtime:any={complete:async()=>{n++;return {choices:[{message:{content:JSON.stringify({tool:'read_file_range',arguments:{path:'value.py',lineStart:1,lineEnd:3}})},finish_reason:'stop'}]};}};
 const flow=await new ToolLoop(runtime,f.tools).highAgentRead(false,'p','Implement value.py',signal(),undefined,undefined,undefined,undefined,{belt:'PYTHON_BUILD',generation:'g',current:()=>true,progress:new LocalCodingProgress(true)});assert.equal(n,3);assert.ok(flow.steps.some((s:any)=>s.error==='NO_PROGRESS'));
 }finally{f.close();}
});
