import {readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {Artifacts} from '../../apps/desktop/src/main/muxboost/artifacts.js';
import {assetRoot} from '../../apps/desktop/src/main/muxboost/owned-paths.js';
import {RepoTools} from '../../apps/desktop/src/main/muxboost/tools.js';
import {LocalRuntime} from '../../apps/desktop/src/main/muxboost/runtime.js';
import {ModelDownloads} from '../../apps/desktop/src/main/muxboost/downloads.js';
import {MuxBoostDeterministicVerifier} from '../../apps/desktop/src/main/muxboost/verifier.js';
import {rankSources} from '../../apps/desktop/src/main/muxboost/authority.js';
import {structureCandidates} from '../../apps/desktop/src/main/muxboost/structure-candidates.js';
import {taskTerms} from '../../apps/desktop/src/main/muxboost/provider-assist.js';
import {modelSelection} from '../../apps/desktop/src/main/muxboost/quality.js';
import {discoveryTasks,heldOut,fixtureInput} from './pass-four-fixtures.js';
const out=resolve('scripts/muxboost/.build/pass-four'),project=join(out,'quality-project'),path=join(out,'measurements.json');
const matrix=JSON.parse(await readFile(path,'utf8')),installed=new Artifacts(assetRoot()),runtime=new LocalRuntime(assetRoot(),installed,new ModelDownloads(assetRoot()));
const tools=new RepoTools({root:join(out,'quality-cache'),executable:installed.executable.bind(installed),verify:installed.verify.bind(installed)} as Artifacts,async()=>project);
const save=()=>writeFile(path,JSON.stringify(matrix,null,2));
matrix.discoveryInitial=matrix.discovery;matrix.discovery=[];
matrix.discoveryCorrection='Initial comparison omitted exact-file inventory. Final comparison includes ignore-aware inventory and exact-file routing in both old and new deterministic paths, matching production.';
const original=globalThis.fetch;globalThis.fetch=(url,init)=>{if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(String(url)))throw Error('LOCAL_ONLY');return original(url,init);};process.once('exit',()=>runtime.killOnExit());
try {
  const prepared=[];
  for(const f of discoveryTasks){
    const started=performance.now(),inventory=await tools.list('p',200),explicit=f.task.match(/src\/[\w.-]+\.(?:tsx?|json)/)?.[0];
    const exactFiles=inventory.files.filter(p=>p===explicit).map(path=>({path,line:1,preview:'Exact requested file'}));
    const query=taskTerms(f.task).map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|');
    const found=exactFiles.length?{matches:[]} : await tools.search('p',query,undefined,50);
    const old=rankSources(f.task,[...exactFiles,...found.matches]),oldMs=performance.now()-started;
    const next=performance.now(),s=await structureCandidates(tools,'p',f.task,found.matches,AbortSignal.timeout(10000));
    const promoted=exactFiles.length?exactFiles:s.exact;
    const candidates=rankSources(f.task,[...exactFiles,...s.candidates,...found.matches]).filter((c,i,all)=>all.findIndex(x=>x.path===c.path)===i).slice(0,8);
    const selected=promoted[0]??candidates[0],row:any={id:f.id,expected:f.path,old:old[0]?.path,oldCorrect:old[0]?.path===f.path,new:selected?.path,newCorrect:selected?.path===f.path,oldMs,newAdditionalMs:performance.now()-next,candidateCount:candidates.length,exact:promoted.length===1};
    matrix.discovery.push(row);prepared.push({f,row,candidates});await save();
  }
  for(const engine of ['eco','high'] as const)for(const {f,row,candidates} of prepared){const started=performance.now();try{const indices=await modelSelection(runtime,engine,false,{task:f.task,candidates,maxSources:1},AbortSignal.timeout(30000));row[engine]={selected:candidates[indices[0]]?.path,correct:candidates[indices[0]]?.path===f.path,durationMs:performance.now()-started};}catch{row[engine]={correct:false,failed:true,durationMs:performance.now()-started};}console.log(engine,f.id,row[engine].correct);await save();}
  const verifier=new MuxBoostDeterministicVerifier(tools),input=await fixtureInput(heldOut[0],tools);
  for(const timing of matrix.timing){timing.revisionBeforeQuotedRefutationFix=timing.revision.final;timing.revision.final=await verifier.verify({...input,userRequest:'Report whether any changes were made.',highDraft:timing.revisionAnswer});}
}finally{await runtime.unload();globalThis.fetch=original;matrix.cleanedUp=runtime.pid===undefined;await save();}
