/** Local MU-1 bounded candidate-patch collaboration (Recovery 03).
 * MU-1 and Eco each produce ONE immutable candidate patch for the exact failed
 * work-order step; the Host evaluates both inside disposable scratch copies with
 * the same public test command; Jev arbitrates on bounded metadata; MU-1 must
 * explicitly request adoption before any real mutation. No candidate is ever
 * applied to the real project by this module. */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { structuredPatch, formatPatch } from 'diff';
import type { CandidateEdit, CandidateEvaluation, CandidatePatch, PlanStep } from '../../muxboost/local-deliberation-contracts.js';
import { validateLocalAction } from './local-action-authority.js';
import { resolveTestRunnerExe, spawnProcessRunner } from './eco-executor.js';
import { shaText } from './owned-paths.js';
import { redactSecrets } from './safety.js';
import type { RepoTools } from './tools.js';

export const CANDIDATE_LIMITS = Object.freeze({ files:3, edits:4, fileBytes:32768, payloadBytes:40000, rationale:240, requirements:8, capsuleChars:3600, cloneFiles:80, cloneFileBytes:100000, testSourceChars:1400, diffChars:900, attemptsChars:700 });

const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const str=(v:unknown,max:number)=>typeof v==='string'&&v.length<=max;
/** Project-relative editable target law, enforced by the existing action validator. */
function safeRelativePath(path:unknown,editable:ReadonlySet<string>):string {
  const rel=String(path).replace(/\\/g,'/');
  if(!editable.has(rel))throw Error('CANDIDATE_TARGET_NOT_EDITABLE');
  validateLocalAction({action:'WRITE_FILE',relativePath:rel,content:'x',reason:'candidate path check'});
  return rel;
}
/** Closed grammar for candidate generation. Content fields first; no tool or approval fields exist. */
export function candidatePatchSchema(files:readonly string[]) {
  const file={type:'string',enum:[...files]};
  return {type:'object',properties:{
    edits:{type:'array',minItems:1,maxItems:CANDIDATE_LIMITS.edits,items:{type:'object',properties:{
      relativePath:file,
      expectedOldText:{type:'string',maxLength:16000},
      replacementText:{type:'string',maxLength:20000},
      newContent:{type:'string',maxLength:CANDIDATE_LIMITS.fileBytes},
    },required:['relativePath','expectedOldText','replacementText','newContent'],additionalProperties:false}},
    requirementIds:{type:'array',maxItems:CANDIDATE_LIMITS.requirements,items:{type:'string',pattern:'^R[1-8]$'}},
    rationaleSummary:{type:'string',maxLength:CANDIDATE_LIMITS.rationale},
  },required:['edits','requirementIds','rationaleSummary'],additionalProperties:false};
}
export function ecoCandidateSchema(files:readonly string[]) {
  const base=candidatePatchSchema(files);
  return {...base,properties:{...base.properties,status:{type:'string',enum:['ACTIONABLE','CANNOT_HELP']},confidence:{type:'number',enum:[0,0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9,1]}},required:['edits','requirementIds','rationaleSummary','status','confidence']};
}
export interface RawCandidate { edits:CandidateEdit[]; requirementIds:string[]; rationaleSummary:string; status?:string; confidence?:number }
/** Strict closed parse + Host normalization: newContent becomes a whole-file EXACT_REPLACE. */
export function parseCandidateOutput(value:unknown,editable:ReadonlySet<string>,current:(path:string)=>{hash:string;text:string}|undefined,eco:boolean):RawCandidate {
  if(!obj(value))throw Error('CANDIDATE_MALFORMED');
  const allowed=['edits','requirementIds','rationaleSummary',...(eco?['status','confidence']:[])];
  if(Object.keys(value).length!==allowed.length||!allowed.every(k=>Object.hasOwn(value,k)))throw Error('CANDIDATE_MALFORMED');
  if(eco&&(!['ACTIONABLE','CANNOT_HELP'].includes(String(value.status))||typeof value.confidence!=='number'||value.confidence<0||value.confidence>1))throw Error('CANDIDATE_MALFORMED');
  if(!Array.isArray(value.edits)||!value.edits.length||value.edits.length>CANDIDATE_LIMITS.edits)throw Error('CANDIDATE_EDITS');
  const edits:CandidateEdit[]=[];
  for(const e of value.edits){
    if(!obj(e)||Object.keys(e).length!==4)throw Error('CANDIDATE_EDIT_SHAPE');
    const relativePath=safeRelativePath(e.relativePath,editable);
    const hasSpan=str(e.expectedOldText,16000)&&str(e.replacementText,20000)&&(e.expectedOldText as string).length>0&&(e.replacementText as string).length>0;
    const hasWhole=str(e.newContent,CANDIDATE_LIMITS.fileBytes)&&(e.newContent as string).length>0;
    if(hasSpan===hasWhole)throw Error('CANDIDATE_EDIT_FORM');
    if(hasWhole){
      const base=current(relativePath);if(!base)throw Error('CANDIDATE_BASE_MISSING');
      edits.push({relativePath,expectedOldText:base.text,replacementText:e.newContent as string});
    }else edits.push({relativePath,expectedOldText:e.expectedOldText as string,replacementText:e.replacementText as string});
  }
  if(new Set(edits.map(x=>x.relativePath)).size!==edits.length)throw Error('CANDIDATE_DUPLICATE_FILE');
  if(edits.length>CANDIDATE_LIMITS.files)throw Error('CANDIDATE_FILES');
  if(!Array.isArray(value.requirementIds)||value.requirementIds.length>CANDIDATE_LIMITS.requirements||!value.requirementIds.every(r=>typeof r==='string'&&/^R[1-8]$/.test(r)))throw Error('CANDIDATE_REQUIREMENTS');
  if(!str(value.rationaleSummary,CANDIDATE_LIMITS.rationale))throw Error('CANDIDATE_RATIONALE');
  return {edits,requirementIds:value.requirementIds as string[],rationaleSummary:value.rationaleSummary as string,...(eco?{status:value.status as string,confidence:value.confidence as number}:{})};
}
/** Host-built immutable candidate: hashes bind it to the file state at creation. */
export function buildCandidatePatch(author:'MU1'|'ECO',id:string,raw:RawCandidate,current:(path:string)=>{hash:string;text:string}|undefined):CandidatePatch {
  const targetFiles=[...new Set(raw.edits.map(e=>e.relativePath))];
  const baseFileHashes=targetFiles.map(p=>{const c=current(p);if(!c)throw Error('CANDIDATE_BASE_MISSING');return c.hash;});
  const patch:CandidatePatch={id,author,targetFiles,baseFileHashes,patchType:'EXACT_REPLACE',patchPayload:raw.edits.map(e=>({...e})),requirementIds:[...raw.requirementIds],rationaleSummary:raw.rationaleSummary,sizeBytes:Buffer.byteLength(JSON.stringify(raw.edits))};
  if(patch.sizeBytes>CANDIDATE_LIMITS.payloadBytes)throw Error('CANDIDATE_TOO_LARGE');
  for(const e of patch.patchPayload)Object.freeze(e);
  for(const v of Object.values(patch))if(v&&typeof v==='object')Object.freeze(v);
  return Object.freeze(patch);
}

// ── Generic test-failure capsule (public facts only; never hidden tests or reference code) ──
export interface FailureCapsule { text:string; failingTests:string[]; bytes:number }
/** Bounded `def test_name` bodies for ONLY the failed public tests. */
export function failedTestSnippets(testText:string,failing:readonly string[],max:number=CANDIDATE_LIMITS.testSourceChars):string {
  const out:string[]=[];let left=max;
  for(const name of failing){
    const m=testText.match(new RegExp(`\\n([ \\t]*)def ${name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\(`));
    if(!m||m.index===undefined)continue;
    const indent=m[1]!,rest=testText.slice(m.index+1),end=rest.search(new RegExp(`\\n${indent.replace(/ /g,' ')}(?:def |class |@|$)`,'m'));
    const body=('def '+rest.slice(rest.indexOf('def ')+4,Math.min(end<0?rest.length:end,2400))).trimEnd();
    const snippet=body.slice(0,left);out.push(snippet);left-=snippet.length;if(left<=0)break;
  }
  return out.join('\n\n').slice(0,max);
}
export function buildFailureCapsule(o:{step:PlanStep;requirements:readonly {id:string;requirement:string}[];failingTests:string[];testFacts:string;testFileText:string;currentSource:{path:string;hash:string;text:string}[];appliedDiff:string;attempts:string;freshness?:{evidence:'CURRENT'|'PRE_MUTATION'|'POST_MUTATION';sourceStateAtFailure:string;mutationsSince:number;stalledEdits:number;trigger:'TEST_FAILURE'|'NO_PROGRESS'}}):FailureCapsule {
  const snippets=failedTestSnippets(o.testFileText,o.failingTests);
  const src=o.currentSource.map(f=>`${f.path} sha256=${f.hash.slice(0,16)}:\n${f.text.slice(0,1400)}`).join('\n\n').slice(0,2400);
  const parts=[
    `Work-order step: ${o.step.id} ${o.step.phase}${o.step.targetFile?' '+o.step.targetFile:''}: ${o.step.objective}`,
    'Requirements under test:\n'+o.requirements.map(r=>`${r.id}: ${r.requirement}`).join('\n'),
    // The capsule never pretends stale test output is current: scratch evaluation supplies the
    // objective current-state verdict, but candidates must know which source the receipt describes.
    o.freshness?`TEST_EVIDENCE_FRESHNESS: ${o.freshness.evidence}\nTrigger: ${o.freshness.trigger}\nSource state at last failed test: ${o.freshness.sourceStateAtFailure||'(unknown)'}\nMutations since that receipt: ${o.freshness.mutationsSince}\nConsecutive non-applying generations on the active step: ${o.freshness.stalledEdits}`:'',
    `Failing public tests: ${o.failingTests.join(', ')||'(none parsed)'}`,
    'Assertion/exception facts:\n'+o.testFacts.slice(0,900),
    snippets?`Failed test source (public tests only):\n${snippets}`:'',
    'Current target source:\n'+src,
    o.appliedDiff?`Diff applied so far:\n${o.appliedDiff.slice(0,CANDIDATE_LIMITS.diffChars)}`:'',
    o.attempts?`Previous attempts and outcomes:\n${o.attempts.slice(0,CANDIDATE_LIMITS.attemptsChars)}`:'',
  ].filter(Boolean);
  const text=redactSecrets(parts.join('\n\n')).slice(0,CANDIDATE_LIMITS.capsuleChars);
  return {text,failingTests:[...o.failingTests],bytes:Buffer.byteLength(text)};
}

// ── Isolated deterministic scratch evaluation ──
export interface ScratchOptions { retainDir?:string|null; signal:AbortSignal; current:()=>boolean }
/** Apply one EXACT_REPLACE edit to scratch text with the same span law as the real edit path. */
export function applyExactReplace(source:string,edit:CandidateEdit):string {
  const start=source.indexOf(edit.expectedOldText);
  if(start<0)throw Error('ACTION_TEXT_NOT_FOUND');
  if(source.indexOf(edit.expectedOldText,start+1)!==-1)throw Error('ACTION_AMBIGUOUS_MATCH');
  const next=source.slice(0,start)+edit.replacementText+source.slice(start+edit.expectedOldText.length);
  if(next===source)throw Error('ACTION_NO_CHANGE');
  return next;
}
function passFail(output:string):{pass:number;fail:number} {
  let pass=0,fail=0;
  for(const m of output.matchAll(/^[ \t]*\S+ \([^)]*\) \.\.\. (ok|FAIL|ERROR|skipped[^\r\n]*)\r?$/gm)){if(m[1]==='ok')pass++;else if(m[1]==='FAIL'||m[1]==='ERROR')fail++;}
  if(!pass&&!fail){const ran=output.match(/Ran (\d+) tests?/);const bad=output.match(/FAILED \((?:failures=(\d+))?(?:,?\s*errors=(\d+))?\)/);if(ran)pass=Number(ran[1]);if(bad){fail=(Number(bad[1]||0)+Number(bad[2]||0));pass=Math.max(0,pass-fail);}}
  return {pass,fail};
}
/**
 * Evaluate one immutable candidate inside a Host-owned disposable scratch copy of the
 * authorized project inventory. Never touches the real project: only scratch files are
 * written; the test runner is the same fixed argv with cwd inside the scratch root.
 */
export async function evaluateCandidatePatch(tools:RepoTools,projectId:string,candidate:CandidatePatch,opts:ScratchOptions):Promise<CandidateEvaluation> {
  const check=()=>{opts.signal.throwIfAborted();if(!opts.current())throw Error('LOCAL_AMPLIFICATION_STALE');};check();
  const scratch=opts.retainDir?opts.retainDir:mkdtempSync(join(tmpdir(),'muxcode-candidate-'));
  mkdirSync(scratch,{recursive:true});
  const eval_:CandidateEvaluation={candidateId:candidate.id,author:candidate.author,applyValid:false,syntaxValid:false,testPassCount:0,testFailCount:0,exitCode:null,changedFiles:[],diffBytes:0,testSummary:'',scratchRetained:opts.retainDir?scratch:null};
  try{
    const inventory=await tools.list(projectId,CANDIDATE_LIMITS.cloneFiles,opts.signal);check();
    for(const rel of inventory.files){
      const source=await tools.readText(projectId,rel);
      if(Buffer.byteLength(source.text)>CANDIDATE_LIMITS.cloneFileBytes)continue;
      const dest=join(scratch,...rel.split('/'));mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,source.text);
    }
    check();
    // Deterministic apply against the scratch copy: base hash, unique span, action content law.
    const diffs:string[]=[];
    for(let i=0;i<candidate.patchPayload.length;i++){
      const edit=candidate.patchPayload[i]!,rel=edit.relativePath,dest=join(scratch,...rel.split('/'));
      const baseIndex=candidate.targetFiles.indexOf(rel);
      let source='';try{source=readFileSync(dest,'utf8');}catch{eval_.applyError='CANDIDATE_BASE_MISSING';return eval_;}
      if(shaText(source)!==candidate.baseFileHashes[baseIndex]){eval_.applyError='CANDIDATE_STALE_BASE';return eval_;}
      let next:string;try{next=applyExactReplace(source,edit);}catch(e){eval_.applyError=(e as Error).message;return eval_;}
      validateLocalAction({action:'WRITE_FILE',relativePath:rel,content:next,reason:'candidate scratch apply'});
      const patch=structuredPatch('a/'+rel,'b/'+rel,source,next,undefined,undefined,{context:3,timeout:100,maxEditLength:4000});
      if(!patch){eval_.applyError='ACTION_DIFF_LIMIT';return eval_;}
      diffs.push(formatPatch(patch));writeFileSync(dest,next);eval_.changedFiles.push(rel);
    }
    eval_.applyValid=true;eval_.diffBytes=diffs.reduce((n,d)=>n+Buffer.byteLength(d),0);
    // Syntax gate: fixed py_compile argv on changed files only.
    const exe=resolveTestRunnerExe('python');
    const syntax=await spawnProcessRunner(exe,['-m','py_compile',...eval_.changedFiles.map(f=>'./'+f)],{cwd:scratch,timeoutMs:30000,capBytes:10000,signal:opts.signal});check();
    eval_.syntaxValid=syntax.exitCode===0&&!syntax.timedOut;
    if(!eval_.syntaxValid){eval_.testSummary=(syntax.stderr||syntax.stdout).slice(0,300);return eval_;}
    // The exact allowed public test command, cwd bounded inside the scratch root.
    const tests=await spawnProcessRunner(exe,['-m','unittest','discover','-v'],{cwd:scratch,timeoutMs:30000,capBytes:10000,signal:opts.signal});check();
    const out=tests.stderr+tests.stdout,counts=passFail(out);
    eval_.exitCode=tests.exitCode;eval_.testPassCount=counts.pass;eval_.testFailCount=counts.fail;
    eval_.testSummary=out.split(/\r?\n/).filter(l=>/^(?:FAIL|ERROR|OK|FAILED|Ran )/.test(l.trim())).slice(0,8).join('\n').slice(0,600);
    return eval_;
  }finally{
    if(!opts.retainDir)rmSync(scratch,{recursive:true,force:true});
  }
}
