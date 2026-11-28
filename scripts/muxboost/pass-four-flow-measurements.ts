import {readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {Artifacts} from '../../apps/desktop/src/main/muxboost/artifacts.js';
import {assetRoot} from '../../apps/desktop/src/main/muxboost/owned-paths.js';
import {LocalRuntime} from '../../apps/desktop/src/main/muxboost/runtime.js';
import {ModelDownloads} from '../../apps/desktop/src/main/muxboost/downloads.js';
import {RepoTools} from '../../apps/desktop/src/main/muxboost/tools.js';
import {MuxBoostDeterministicVerifier} from '../../apps/desktop/src/main/muxboost/verifier.js';
import {verifyHighDraft,type ReviewComplete} from '../../apps/desktop/src/main/muxboost/reviewer.js';
import {heldOut,fixtureInput} from './pass-four-fixtures.js';
const out=resolve('scripts/muxboost/.build/pass-four'),path=join(out,'measurements.json'),matrix=JSON.parse(await readFile(path,'utf8'));
const artifacts=new Artifacts(assetRoot()),runtime=new LocalRuntime(assetRoot(),artifacts,new ModelDownloads(assetRoot())),tools=new RepoTools(artifacts,async()=>join(out,'quality-project')),verifier=new MuxBoostDeterministicVerifier(tools);
const original=globalThis.fetch;globalThis.fetch=(url,init)=>{if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(String(url)))throw Error('LOCAL_ONLY');return original(url,init);};process.once('exit',()=>runtime.killOnExit());
const complete:ReviewComplete=async(id,gpu,messages,schema,signal)=>{const r=await runtime.complete(id,gpu,messages,{schema,maxTokens:schema?300:400,signal});if(r.choices?.[0]?.finish_reason==='length')throw Error('TRUNCATED');return String(r.choices?.[0]?.message?.content??'');};
try {
  const input=await fixtureInput(heldOut[0],tools),request='Name the class and cite its line.',evidence='src/cache.ts:2 export class CacheReader {';
  let started=performance.now();const draft=await complete('high',false,[{role:'system',content:'Answer concisely using only supplied evidence.'},{role:'user',content:request+' '+evidence}],undefined,AbortSignal.timeout(30000)),directMs=performance.now()-started;
  const cycle={...input,userRequest:request,highDraft:draft,evidence,ecoGpu:false,highGpu:false};
  started=performance.now();const verified=await verifyHighDraft({...cycle,ecoEnabled:false},i=>verifier.verify(i),complete,AbortSignal.timeout(45000)),verifyMs=performance.now()-started;
  started=performance.now();const critiqued=await verifyHighDraft({...cycle,ecoEnabled:true},i=>verifier.verify(i),complete,AbortSignal.timeout(65000)),criticFlowMs=performance.now()-started;
  started=performance.now();const revised=await verifyHighDraft({...cycle,userRequest:'Report whether any changes were made.',highDraft:'I patched src/cache.ts.',evidence:'Only read-only evidence is available. No mutation occurred.',ecoEnabled:false},i=>verifier.verify(i),complete,AbortSignal.timeout(45000)),revisionFlowMs=performance.now()-started;
  matrix.finalFlow={backend:'CPU',directMs,verifyMs,highPlusVerifierMs:directMs+verifyMs,criticFlowMs,highPlusVerifierCriticMs:directMs+criticFlowMs,revisionFlowMs,draft,verified,critiqued,revised};
}catch(error){matrix.finalFlowFailure=error instanceof Error?error.name:'error';process.exitCode=1;}
finally{await runtime.unload();globalThis.fetch=original;matrix.cleanedUp=runtime.pid===undefined;await writeFile(path,JSON.stringify(matrix,null,2));console.log(JSON.stringify(matrix.finalFlow??matrix.finalFlowFailure));}
