import {readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {Artifacts} from '../../apps/desktop/src/main/muxboost/artifacts.js';
import {assetRoot} from '../../apps/desktop/src/main/muxboost/owned-paths.js';
import {LocalRuntime} from '../../apps/desktop/src/main/muxboost/runtime.js';
import {ModelDownloads} from '../../apps/desktop/src/main/muxboost/downloads.js';
import {RepoTools} from '../../apps/desktop/src/main/muxboost/tools.js';
import {MuxBoostDeterministicVerifier} from '../../apps/desktop/src/main/muxboost/verifier.js';
import {critiqueHighDraft} from '../../apps/desktop/src/main/muxboost/reviewer.js';
import {heldOut,fixtureInput} from './pass-four-fixtures.js';
const out=resolve('scripts/muxboost/.build/pass-four'),path=join(out,'measurements.json'),matrix=JSON.parse(await readFile(path,'utf8'));
const artifacts=new Artifacts(assetRoot()),runtime=new LocalRuntime(assetRoot(),artifacts,new ModelDownloads(assetRoot())),tools=new RepoTools(artifacts,async()=>join(out,'quality-project')),verifier=new MuxBoostDeterministicVerifier(tools);
const original=globalThis.fetch;globalThis.fetch=(url,init)=>{if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(String(url)))throw Error('LOCAL_ONLY');return original(url,init);};process.once('exit',()=>runtime.killOnExit());
matrix.criticInitial=matrix.critic;matrix.critic=[];matrix.criticAudit='Final bounded-summary input. Awaiting semantic audit of nonempty issue outputs.';
const save=()=>writeFile(path,JSON.stringify(matrix,null,2));
try{for(const f of heldOut){const input=await fixtureInput(f,tools),d=await verifier.verify(input);const r=await critiqueHighDraft({enabled:true,request:f.request,draft:f.draft,evidence:f.evidence+(f.events?' Tool events: '+JSON.stringify(f.events):''),sources:input.sourceRefs,ecoGpu:false,highGpu:false},async(id,gpu,messages,schema,signal)=>{const response=await runtime.complete(id,gpu,messages,{schema,maxTokens:300,signal});if(response.choices?.[0]?.finish_reason==='length')throw Error('TRUNCATED');return String(response.choices?.[0]?.message?.content??'');},AbortSignal.timeout(35000));matrix.critic.push({id:f.id,category:f.category,planted:f.planted??null,deterministic:d,critic:r,trueIssueCaught:false,falseIssue:!f.planted&&r.issues.length>0,malformed:r.status==='SKIPPED'});console.log(f.id,r.status,JSON.stringify(r.issues));await save();}}
finally{await runtime.unload();globalThis.fetch=original;matrix.cleanedUp=runtime.pid===undefined;await save();}
