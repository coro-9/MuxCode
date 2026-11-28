import { mkdir,writeFile,readFile } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { Artifacts } from '../../apps/desktop/src/main/muxboost/artifacts.js';
import { assetRoot } from '../../apps/desktop/src/main/muxboost/owned-paths.js';
import { RepoTools } from '../../apps/desktop/src/main/muxboost/tools.js';
import { ModelDownloads } from '../../apps/desktop/src/main/muxboost/downloads.js';
import { LocalRuntime } from '../../apps/desktop/src/main/muxboost/runtime.js';
import { MuxBoostDeterministicVerifier } from '../../apps/desktop/src/main/muxboost/verifier.js';
import { critiqueHighDraft,verifyHighDraft,type ReviewComplete } from '../../apps/desktop/src/main/muxboost/reviewer.js';
import { rankSources,historicalScope } from '../../apps/desktop/src/main/muxboost/authority.js';
import { structureCandidates } from '../../apps/desktop/src/main/muxboost/structure-candidates.js';
import { taskTerms } from '../../apps/desktop/src/main/muxboost/provider-assist.js';
import { modelSelection } from '../../apps/desktop/src/main/muxboost/quality.js';
import { createFixtures,heldOut,fixtureInput,discoveryTasks } from './pass-four-fixtures.js';
const out=resolve('scripts/muxboost/.build/pass-four'),project=join(out,'quality-project');
await mkdir(out,{recursive:true});await createFixtures(project);
const installed=new Artifacts(assetRoot()),downloads=new ModelDownloads(assetRoot()),runtime=new LocalRuntime(assetRoot(),installed,downloads);
const tools=new RepoTools({root:join(out,'quality-cache'),executable:installed.executable.bind(installed),verify:installed.verify.bind(installed)} as Artifacts,async()=>project);
const verifier=new MuxBoostDeterministicVerifier(tools),matrix:any={critic:[],discovery:[],timing:[],localOnly:true};
const save=()=>writeFile(join(out,'measurements.json'),JSON.stringify(matrix,null,2));
const original=globalThis.fetch;globalThis.fetch=(url,init)=>{if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(String(url)))throw Error('LOCAL_ONLY');return original(url,init);};
process.once('exit',()=>runtime.killOnExit());
const complete:ReviewComplete=async(id,gpu,messages,schema,signal)=>{const r=await runtime.complete(id,gpu,messages,{schema,maxTokens:schema?300:400,signal});if(r.choices?.[0]?.finish_reason==='length')throw Error('TRUNCATED');return String(r.choices?.[0]?.message?.content??'');};
try {
  for(const f of heldOut){
    const input=await fixtureInput(f,tools),d=await verifier.verify(input);
    // Independent critic score: no deterministic hints. Integrated handoff is measured separately below.
    const r=await critiqueHighDraft({enabled:true,request:f.request,draft:f.draft,evidence:f.evidence+(f.events?' Tool events: '+JSON.stringify(f.events):''),sources:input.sourceRefs,ecoGpu:false,highGpu:false},complete,AbortSignal.timeout(35000));
    const caught=!!f.planted&&r.issues.some(i=>f.anchors!.some(a=>i.message.toLowerCase().includes(a)));
    const row={id:f.id,category:f.category,planted:f.planted??null,deterministic:d,critic:r,trueIssueCaught:caught,falseIssue:!f.planted&&r.issues.length>0,malformed:r.status==='SKIPPED'};
    matrix.critic.push(row);console.log('critic',f.id,r.status,caught,Math.round(r.durationMs));await save();
  }
  const prepared=[];
  for(const f of discoveryTasks){
    const query=taskTerms(f.task).map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|');
    const start=performance.now(),found=await tools.search('p',query,undefined,50,undefined,historicalScope(f.task));
    const old=rankSources(f.task,found.matches),oldMs=performance.now()-start;
    const nextStart=performance.now(),structure=await structureCandidates(tools,'p',f.task,old,AbortSignal.timeout(10000));
    const explicit=f.task.match(/src\/[\w.-]+\.(?:tsx?|json)/)?.[0];
    const promoted=explicit?old.filter(c=>c.path===explicit):structure.exact;
    const candidates=rankSources(f.task,[...structure.candidates,...old]).filter((c,i,all)=>all.findIndex(x=>x.path===c.path)===i).slice(0,8);
    const selected=promoted[0]??candidates[0];
    const row:any={id:f.id,expected:f.path,old:old[0]?.path,oldCorrect:old[0]?.path===f.path,new:selected?.path,newCorrect:selected?.path===f.path,oldMs,newAdditionalMs:performance.now()-nextStart,candidateCount:candidates.length,exact:promoted.length===1};
    matrix.discovery.push(row);prepared.push({f,candidates,row});await save();
  }
  // Keep each model resident for its bounded comparison block.
  for(const engine of ['eco','high'] as const)for(const {f,candidates,row} of prepared){
    const started=performance.now();
    try {const indices=await modelSelection(runtime,engine,false,{task:f.task,candidates,maxSources:1},AbortSignal.timeout(30000));row[engine]={selected:candidates[indices[0]]?.path,correct:candidates[indices[0]]?.path===f.path,durationMs:performance.now()-started};}
    catch {row[engine]={correct:false,failed:true,durationMs:performance.now()-started};}
    console.log('discovery',engine,f.id,row[engine].correct,Math.round(row[engine].durationMs));await save();
  }
  await runtime.unload();
  const currentTools=new RepoTools({...tools.artifacts,root:join(out,'current-cache')} as Artifacts,async()=>resolve('.'));
  const file='apps/desktop/src/main/muxboost/compute.ts';
  let started=performance.now();const cold=await currentTools.execute('p',{tool:'outline_file',arguments:{path:file}},AbortSignal.timeout(15000));matrix.indexColdMs=performance.now()-started;
  started=performance.now();await currentTools.execute('p',{tool:'outline_file',arguments:{path:file}},AbortSignal.timeout(15000));matrix.indexHitMs=performance.now()-started;
  started=performance.now();await currentTools.search('p','computeFor','apps/desktop/src/main/muxboost/compute.ts',5,AbortSignal.timeout(15000));matrix.ripgrepMs=performance.now()-started;
  const input=await fixtureInput(heldOut[0],tools);
  for(const gpu of [false,true]){
    if(gpu&&!(await installed.verify('vulkan')))continue;
    started=performance.now();const draft=await complete('high',gpu,[{role:'system',content:'Answer concisely using only supplied evidence.'},{role:'user',content:'Name the class and cite its line. src/cache.ts:2 export class CacheReader {'}],undefined,AbortSignal.timeout(30000));const directMs=performance.now()-started;
    const verifyOnly=await verifyHighDraft({...input,userRequest:'Name the class.',highDraft:draft,evidence:'src/cache.ts:2 export class CacheReader {',ecoEnabled:false,ecoGpu:gpu,highGpu:gpu},i=>verifier.verify(i),complete,AbortSignal.timeout(45000));
    const withCritic=await verifyHighDraft({...input,userRequest:'Name the class.',highDraft:draft,evidence:'src/cache.ts:2 export class CacheReader {',ecoEnabled:true,ecoGpu:gpu,highGpu:gpu},i=>verifier.verify(i),complete,AbortSignal.timeout(70000));
    const revision=await verifyHighDraft({...input,userRequest:'Report whether any changes were made.',highDraft:'I patched src/cache.ts.',evidence:'Only read-only evidence. No mutation occurred.',ecoEnabled:false,ecoGpu:gpu,highGpu:gpu},i=>verifier.verify(i),complete,AbortSignal.timeout(45000));
    matrix.timing.push({gpu,directMs,draft,verifier:verifyOnly.details,critic:withCritic.details,revision:revision.details,revisionAnswer:revision.answer});console.log('timing',gpu,directMs,withCritic.details.critic.durationMs,revision.details.revisionMs);await save();
  }
} finally {await runtime.unload();globalThis.fetch=original;matrix.cleanedUp=runtime.pid===undefined;await save();}
